import React, {useMemo, useState} from "react";
import {formatValue} from "./values";
import {displayText} from "./Formula";
import {SlidingTabContainer} from "./TabsBar";
import {AppTooltip} from "../workbench/ui/AppTooltip";
import "./heat-breakdown.css";

const FALLBACK_ZONES = [
  {id: "cockpit", key: "cockpit_w", label: "驾驶舱"},
  {id: "cabin", key: "cabin_w", label: "客舱"},
];

/** Preserve residual signs without rounding a nonzero load to zero. @param {unknown} value @returns {string} */
function signed(value) {
  if (!Number.isFinite(value)) return "—";
  return (value > 0 ? "+" : value < 0 ? "−" : "") + formatValue(Math.abs(value), 1);
}

/** Encode signed heat flow into warm gain or cool loss stroke ink. @param {unknown} value @returns {string} */
function flowColor(value) {
  return value > 0 ? "#d47b0b" : value < 0 ? "#087da2" : "#5e757d";
}

/** Turn any backend zone descriptor into one stable rendering record. @param {unknown} zone @param {number} index @returns {{id:string,key:string,label:string}} */
function normalizeZone(zone, index) {
  if (Array.isArray(zone)) {
    const key = String(zone[0] ?? `zone_${index + 1}`);
    return {id: key.replace(/_w$/, ""), key, label: displayText(zone[1] || key)};
  }
  if (typeof zone === "string") return {id: zone.replace(/_w$/, ""), key: zone, label: displayText(zone)};
  const value = zone && typeof zone === "object" ? zone : {};
  const id = String(value.id ?? value.key ?? `zone_${index + 1}`);
  const key = String(value.key ?? value.field ?? `${id}_w`);
  return {id, key, label: displayText(value.label || value.title || value.name || id)};
}

/** Resolve dynamic zones while keeping old two-zone responses renderable. @param {object} sankey @returns {{id:string,key:string,label:string}[]} */
function resolveZones(sankey) {
  return Array.isArray(sankey?.zones) && sankey.zones.length ? sankey.zones.map(normalizeZone) : FALLBACK_ZONES;
}

/** Read a source contribution for one zone, including the legacy cabin complement. @param {object} row @param {object} zone @param {number} index @param {{id:string,key:string,label:string}[]} zones @returns {number|null} */
function zoneValue(row, zone, index, zones) {
  const direct = row?.by_zone?.[zone.id] ?? row?.by_zone?.[zone.key] ?? row?.[zone.key] ?? row?.[zone.id];
  if (Number.isFinite(direct)) return direct;
  const total = row?.total_w ?? row?.value;
  if (zones.length === 2 && index === 1 && Number.isFinite(row?.cockpit_w) && Number.isFinite(total)) return total - row.cockpit_w;
  return null;
}

/** Resolve a target total from either `targets` records or top-level legacy fields. @param {object} caseResult @param {object} sankey @param {object} zone @param {number} index @returns {number|null} */
function targetValue(caseResult, sankey, zone, index) {
  const targets = sankey?.targets;
  if (Array.isArray(targets)) {
    const found = targets.find(target => Array.isArray(target)
      ? target[0] === zone.id || target[0] === zone.key
      : target?.id === zone.id || target?.key === zone.key || target?.zone_id === zone.id);
    const value = Array.isArray(found) ? found[1] : found?.value ?? found?.value_w ?? found?.total_w ?? found?.[zone.key];
    if (Number.isFinite(value)) return value;
  } else if (targets && typeof targets === "object") {
    const value = targets[zone.id] ?? targets[zone.key];
    if (Number.isFinite(value)) return value;
  }
  const value = caseResult?.[zone.key] ?? caseResult?.[zone.id];
  if (Number.isFinite(value)) return value;
  return index === 0 && zone.key === "cockpit_w" && Number.isFinite(caseResult?.cockpit_w) ? caseResult.cockpit_w : null;
}

/** Display only the nonzero zone details for a source row. @param {object} row @param {{id:string,key:string,label:string}[]} zones @returns {React.ReactNode} */
function zoneSummary(row, zones) {
  const active = zones.filter((zone, index) => {
    const value = zoneValue(row, zone, index, zones);
    return Number.isFinite(value) && Math.abs(value) >= 1e-9;
  });
  if (!active.length) return "暂无分区热流";
  if (active.length > 3) return `共 ${active.length} 个温区`;
  return active.map(zone => <span key={zone.id}>{zone.label} {signed(zoneValue(row, zone, zones.indexOf(zone), zones))} W</span>);
}

/** Convert an excluded item reason into a readable Chinese phrase. @param {unknown} value @returns {string} */
function excludedReason(value) {
  const text = displayText(value);
  return text === "floor gate closed" || text === "floor_gate_closed" ? "地板闸门关闭" : text?.replace(/_/g, " ") || "未计入总热平衡";
}

/** Interactive multi-source to dynamic-zone Sankey diagram synchronized with blueprint and canvas. @param {object} props @returns {React.ReactElement|null} */
function SankeyDiagram({caseResult, sankey, rows, zones, scope, hoveredId, onHoverRow, onSelectNode}) {
  if (!rows.length) return null;
  const width = 560, rowStep = 34, topPad = 18;
  const height = Math.max(200, Math.max(rows.length * 34, zones.length * 64) + 36);
  const srcBarX = 166, srcBarW = 7, dstBoxX = 414, dstBoxW = 136;
  const maxFlow = Math.max(1, ...rows.flatMap(row => [Math.abs(row.power || 0), ...zones.map((zone, index) => Math.abs(zoneValue(row, zone, index, zones) || 0))]));
  const zoneY = zones.map((_, index) => Math.round(height * (index + 1) / (zones.length + 1)));
  const ribbonStart = srcBarX + srcBarW + 2, ribbonEnd = dstBoxX - 2;
  const c1 = Math.round(ribbonStart + (ribbonEnd - ribbonStart) * 0.44), c2 = Math.round(ribbonStart + (ribbonEnd - ribbonStart) * 0.56);
  return <div className="sankey-card" data-testid="workflow-sankey">
    <div className="sankey-legend">
      <span><i style={{background: "#d47b0b"}}/>得热（制冷需求）</span>
      <span><i style={{background: "#087da2"}}/>散热（加热需求）</span>
    </div>
    <svg className={`sankey-svg ${hoveredId ? "has-hover" : ""}`} viewBox={`0 0 ${width} ${height}`} role="img" aria-label="分温区热流桑基图">
      {rows.map((row, index) => {
        const y = topPad + 14 + index * rowStep, rowId = row.id || String(index), isHovered = hoveredId === rowId;
        return <g key={`ribbon-${rowId}`} className={`sankey-flow-group ${isHovered ? "is-hovered" : ""}`} data-sankey-node={row.node_id} data-port={row.port}
          onMouseEnter={() => onHoverRow(row, rowId)} onMouseLeave={() => onHoverRow(null, null)} onClick={() => onSelectNode?.(row.node_id, row.port)}>
          {zones.map((zone, zoneIndex) => {
            const power = zoneValue(row, zone, zoneIndex, zones);
            if (!Number.isFinite(power) || Math.abs(power) < 1e-6) return null;
            const targetY = zoneY[zoneIndex] + (index - (rows.length - 1) / 2) * 3.1;
            const strokeW = Math.max(2.2, Math.min(18, (Math.abs(power) / maxFlow) * 18));
            const scopeDim = scope !== "total_w" && scope !== zone.key;
            return <path key={zone.id} className={`sankey-ribbon ${scopeDim ? "is-scope-muted" : ""}`} d={`M ${ribbonStart} ${y} C ${c1} ${y}, ${c2} ${targetY}, ${ribbonEnd} ${targetY}`}
              fill="none" stroke={flowColor(power)} strokeWidth={strokeW} strokeLinecap="round"
              aria-label={`${row.displayLabel} 流向 ${zone.label} ${signed(power)} W`}/>;
          })}
        </g>;
      })}
      {rows.map((row, index) => {
        const y = topPad + 14 + index * rowStep, rowId = row.id || String(index), isHovered = hoveredId === rowId, color = flowColor(row.power);
        return <g key={`src-${rowId}`} className={`sankey-source ${isHovered ? "is-hovered" : ""}`} role="button" tabIndex={0} aria-label={`${row.displayLabel} ${signed(row.power)} W`}
          onMouseEnter={() => onHoverRow(row, rowId)} onFocus={() => onHoverRow(row, rowId)} onMouseLeave={() => onHoverRow(null, null)} onBlur={() => onHoverRow(null, null)} onClick={() => onSelectNode?.(row.node_id, row.port)}
          onKeyDown={event => {if (event.key === "Enter" || event.key === " ") {event.preventDefault(); onSelectNode?.(row.node_id, row.port);}}}>
          <rect x="2" y={y - 13} width={srcBarX + srcBarW - 2} height="26" rx="5" className="sankey-source-hit"/><rect x={srcBarX} y={y - 10} width={srcBarW} height="20" rx="2.5" fill={color}/>
          <text x="8" y={y + 4} className="sankey-src-name">{row.displayLabel.slice(0, 7)}</text><text x={srcBarX - 6} y={y + 4} textAnchor="end" className="sankey-src-val" fill={color}>{signed(row.power)} W</text>
        </g>;
      })}
      {zones.map((zone, index) => {
        const value = targetValue(caseResult, sankey, zone, index), color = flowColor(value ?? 0), focused = scope === "total_w" || scope === zone.key;
        return <g key={zone.id} className={`sankey-zone ${focused ? "" : "is-scope-muted"}`} transform={`translate(${dstBoxX} ${zoneY[index] - 28})`}>
          <rect width={dstBoxW} height="56" rx="8" className="sankey-zone-card"/><rect width="5" height="56" rx="2.5" fill={color}/><text x="16" y="23" className="sankey-zone-title">{zone.label}</text><text x="16" y="43" className="sankey-zone-value" fill={color}>{signed(value)} W</text>
        </g>;
      })}
    </svg>
  </div>;
}

/** Compare applied heat contributions with an interactive dynamic Sankey diagram and signed breakdown. @param {object} props @returns {React.ReactElement} */
export function HeatBreakdown({caseResult, draft, onSelectNode, onHoverHeat}) {
  const [scope, setScope] = useState("total_w"), [hoveredId, setHoveredId] = useState(null);
  const sankey = caseResult?.sankey ?? {}, zones = useMemo(() => resolveZones(sankey), [sankey]);
  const sources = Array.isArray(sankey.sources) ? sankey.sources : [], excluded = Array.isArray(sankey.excluded) ? sankey.excluded : [];
  const transfers = Array.isArray(sankey.transfers) ? sankey.transfers : [];
  const activeScope = scope === "total_w" || zones.some(zone => zone.key === scope) ? scope : "total_w";
  const rows = sources.map(source => {
    const node = draft?.nodes?.find(item => item.id === source.node_id), displayLabel = displayText(source.label || node?.title) || "扩展热源";
    const zone = zones.find(item => item.key === activeScope), zoneIndex = zone ? zones.indexOf(zone) : -1;
    const scopedValue = zone ? zoneValue(source, zone, zoneIndex, zones) : source[activeScope];
    return {...source, displayLabel, power: scopedValue ?? (activeScope === "total_w" ? source.value ?? source.total_w : null)};
  });
  const scopes = zones.length > 1 ? [["total_w", "整机"], ...zones.map(zone => [zone.key, zone.label])] : [];
  const magnitudes = rows.map(row => Number.isFinite(row.power) ? Math.abs(row.power) : 0), sum = magnitudes.reduce((total, value) => total + value, 0), peak = Math.max(0, ...magnitudes);

  /** Synchronize Sankey/list hover with the aircraft blueprint and canvas nodes. @param {object|null} row @param {string|null} rowId @returns {void} */
  function handleHoverRow(row, rowId) {
    setHoveredId(rowId);
    if (!row) {onHoverHeat?.(null); return;}
    onHoverHeat?.({source: "heat", nodeId: row.node_id, port: row.port || "", label: row.displayLabel, power: row.power});
  }

  return <section className="heat-breakdown" data-testid="heat-breakdown" aria-label="热流构成">
    <header><strong>{displayText(caseResult?.label) || "热流构成"}</strong>{caseResult?.opposite_sign_zones && <span>两舱冷热相反</span>}</header>
    {scopes.length > 1 && <SlidingTabContainer activeKey={activeScope} variant="solid-pill" className="heat-scopes" role="group" aria-label="热流范围">
      {scopes.map(([id, label]) => <button type="button" key={id} data-heat-scope={id} aria-pressed={id === activeScope} onClick={() => setScope(id)}>{label}</button>)}
    </SlidingTabContainer>}
    <SankeyDiagram {...{caseResult, sankey, rows, zones, scope: activeScope, hoveredId, onSelectNode}} onHoverRow={handleHoverRow}/>
    {caseResult?.sankey?.balance?.passed === false && <p className="heat-balance-warning" role="alert">热流守恒校验未通过，请检查分区传热与未计入项。</p>}
    <div className="heat-grid heat-axis">
      <div><span>← 散热</span><b>0 W</b><span>得热 →</span></div>
      <AppTooltip label="占比按所选范围内各项热流绝对值之和计算。" side="top">
        <strong className="col-start-[-2] text-right">占比</strong>
      </AppTooltip>
    </div>
    {rows.map((row, index) => {
      const rowId = row.id || String(index), isHovered = hoveredId === rowId;
      return <button type="button" key={rowId} className={`heat-grid heat-row ${isHovered ? "is-hovered" : ""}`} data-heat-node={row.node_id} data-port={row.port}
        data-direction={row.power < 0 ? "negative" : row.power > 0 ? "positive" : "zero"} aria-label={`选择 ${row.displayLabel} ${signed(row.power)} W`} onMouseEnter={() => handleHoverRow(row, rowId)} onFocus={() => handleHoverRow(row, rowId)} onMouseLeave={() => handleHoverRow(null, null)} onBlur={() => handleHoverRow(null, null)} onClick={() => onSelectNode?.(row.node_id, row.port)}>
        <span className="heat-name">{row.displayLabel}</span><span className="heat-track" aria-hidden="true"><i style={{width: (peak ? magnitudes[index] / peak * 50 : 0) + "%"}}/></span>
        <span className="heat-reading"><b>{signed(row.power)} W</b>
          <small className="flex flex-wrap justify-end gap-x-2 gap-y-0.5">{zoneSummary(row, zones)}</small>
        </span>
        <strong className="heat-share">{sum && Number.isFinite(row.power) ? (100 * magnitudes[index] / sum).toFixed(1) + "%" : "—"}</strong>
      </button>;
    })}
    {!rows.length && <p className="empty-state">当前工况暂无热流数据</p>}
    {transfers.length > 0 && <div className="heat-transfers"><b>舱间传热（净抵消）</b>{transfers.map((item, index) => <p key={index}>{displayText(item.from_label || item.from || item.source || "源温区")} → {displayText(item.to_label || item.to || item.target || "目标温区")}：{signed(item.value_w ?? item.value ?? item.total_w)} W</p>)}</div>}
    <div className="heat-excluded"><b>未计入项</b>{excluded.length ? excluded.map((item, index) =>
      <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1" key={index}>
        <span>{displayText(item.label) || "扩展热源"}</span><span>{excludedReason(item.reason)}</span><span>0 W</span>
        {Number.isFinite(item.total_w) && item.total_w !== 0 && <small>物理输出 {signed(item.total_w)} W</small>}
      </p>) : <p>无</p>}</div>
  </section>;
}
