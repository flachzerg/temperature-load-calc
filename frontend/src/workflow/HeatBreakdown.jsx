import React, {useMemo, useState} from "react";
import {Maximize2, Minimize2} from "lucide-react";
import {AppTooltip, Button} from "@/design-system/index.js";
import {formatValue, formatWatts} from "./values";
import {displayText} from "./Formula";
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
  return value > 0 ? "var(--wb-thermal-hot)" : value < 0 ? "var(--wb-thermal-cold)" : "var(--wb-thermal-neutral)";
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
  return text === "floor gate closed" || text === "floor_gate_closed" ? "已关闭地板计算" : text?.replace(/_/g, " ") || "未计入总热平衡";
}

/** Interactive multi-source to dynamic-zone Sankey diagram synchronized with blueprint and canvas.
 * Hovering either a source path or a right-side zone card highlights matching flows and syncs to the aircraft blueprint.
 * @param {object} props @returns {React.ReactElement|null} */
function SankeyDiagram({caseResult, sankey, rows, zones, hoveredId, hoveredZoneId, onHoverRow, onHoverZone, onSelectNode}) {
  if (!rows.length) return null;
  const width = 560, rowStep = 34, topPad = 18;
  const height = Math.max(200, Math.max(rows.length * 34, zones.length * 64) + 36);
  const srcBarX = 166, srcBarW = 7, dstBoxX = 414, dstBoxW = 136;
  const maxFlow = Math.max(1, ...rows.flatMap(row => [Math.abs(row.power || 0), ...zones.map((zone, index) => Math.abs(zoneValue(row, zone, index, zones) || 0))]));
  const zoneY = zones.map((_, index) => Math.round(height * (index + 1) / (zones.length + 1)));
  const ribbonStart = srcBarX + srcBarW + 2, ribbonEnd = dstBoxX - 2;
  const c1 = Math.round(ribbonStart + (ribbonEnd - ribbonStart) * 0.44), c2 = Math.round(ribbonStart + (ribbonEnd - ribbonStart) * 0.56);
  const anyHover = Boolean(hoveredId || hoveredZoneId);
  return <div className="sankey-card" data-testid="workflow-sankey">
    <div className="sankey-legend">
      <span><i style={{background: "var(--wb-thermal-hot)"}}/>得热（制冷需求）</span>
      <span><i style={{background: "var(--wb-thermal-cold)"}}/>散热（加热需求）</span>
      <small>悬停路径或温区联动蓝图高亮</small>
    </div>
    <svg className={`sankey-svg ${anyHover ? "has-hover" : ""}`} viewBox={`0 0 ${width} ${height}`} role="img" aria-label="分温区热流桑基图">
      {rows.map((row, index) => {
        const y = topPad + 14 + index * rowStep, rowId = row.id || String(index), isRowHovered = hoveredId === rowId;
        return <g key={`ribbon-${rowId}`} className={`sankey-flow-group ${isRowHovered ? "is-hovered" : ""}`} data-sankey-node={row.node_id} data-port={row.port}
          onMouseEnter={() => onHoverRow(row, rowId)} onMouseLeave={() => onHoverRow(null, null)} onClick={() => onSelectNode?.(row.node_id, row.port)}>
          {zones.map((zone, zoneIndex) => {
            const power = zoneValue(row, zone, zoneIndex, zones);
            if (!Number.isFinite(power) || Math.abs(power) < 1e-6) return null;
            const targetY = zoneY[zoneIndex] + (index - (rows.length - 1) / 2) * 3.1;
            const strokeW = Math.max(2.2, Math.min(18, (Math.abs(power) / maxFlow) * 18));
            const isZoneMatch = hoveredZoneId && hoveredZoneId === zone.id;
            const isRibbonHot = isRowHovered || isZoneMatch;
            return <path key={zone.id} className={`sankey-ribbon ${isRibbonHot ? "is-ribbon-hovered" : ""}`} d={`M ${ribbonStart} ${y} C ${c1} ${y}, ${c2} ${targetY}, ${ribbonEnd} ${targetY}`}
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
        const value = targetValue(caseResult, sankey, zone, index), color = flowColor(value ?? 0);
        const isZoneHovered = hoveredZoneId === zone.id;
        return <g
          key={zone.id}
          className={`sankey-zone ${isZoneHovered ? "is-hovered" : ""}`}
          data-sankey-zone={zone.id}
          role="button"
          tabIndex={0}
          aria-label={`${zone.label} 总热流 ${signed(value)} W`}
          transform={`translate(${dstBoxX} ${zoneY[index] - 28})`}
          onMouseEnter={() => onHoverZone(zone, value)}
          onFocus={() => onHoverZone(zone, value)}
          onMouseLeave={() => onHoverZone(null, null)}
          onBlur={() => onHoverZone(null, null)}
        >
          <rect width={dstBoxW} height="56" rx="6" className="sankey-zone-card"/><rect width="5" height="56" rx="2.5" fill={color}/><text x="16" y="23" className="sankey-zone-title">{zone.label}</text><text x="16" y="43" className="sankey-zone-value" fill={color}>{signed(value)} W</text>
        </g>;
      })}
    </svg>
  </div>;
}

/** Compare applied heat contributions with an interactive dynamic Sankey diagram and signed breakdown.
 * Natively displays all zones on the right side without redundant zone-scope toggle buttons.
 * @param {object} props @returns {React.ReactElement} */
export function HeatBreakdown({
  caseResult,
  draft,
  onSelectNode,
  onHoverHeat,
  caseSelectorSlot = null,
  expanded = false,
  onToggleExpand = null,
}) {
  const [hoveredId, setHoveredId] = useState(null);
  const [hoveredZoneId, setHoveredZoneId] = useState(null);
  const sankey = caseResult?.sankey ?? {}, zones = useMemo(() => resolveZones(sankey), [sankey]);
  const sources = Array.isArray(sankey.sources) ? sankey.sources : [], excluded = Array.isArray(sankey.excluded) ? sankey.excluded : [];
  const transfers = Array.isArray(sankey.transfers) ? sankey.transfers : [];
  const rows = sources.map(source => {
    const node = draft?.nodes?.find(item => item.id === source.node_id), displayLabel = displayText(source.label || node?.title) || "扩展热源";
    return {...source, displayLabel, power: source.total_w ?? source.value ?? null};
  });
  const magnitudes = rows.map(row => Number.isFinite(row.power) ? Math.abs(row.power) : 0), sum = magnitudes.reduce((total, value) => total + value, 0), peak = Math.max(0, ...magnitudes);
  const netLoad = caseResult?.total_w;
  const hasNetLoad = Number.isFinite(netLoad);
  const netTone = netLoad > 0 ? "hot" : netLoad < 0 ? "cold" : "neutral";
  const netText = hasNetLoad ? (netLoad === 0 ? "0 W" : formatWatts(netLoad)) : null;

  /** Synchronize Sankey/list path hover with the aircraft blueprint and canvas nodes. @param {object|null} row @param {string|null} rowId @returns {void} */
  function handleHoverRow(row, rowId) {
    setHoveredZoneId(null);
    setHoveredId(rowId);
    if (!row) {onHoverHeat?.(null); return;}
    onHoverHeat?.({
      source: "heat",
      group: "heat_path",
      id: row.id || row.node_id || rowId,
      heatPath: row.id || "",
      nodeId: row.node_id,
      port: row.port || "",
      label: row.displayLabel,
      power: row.power,
    });
  }

  /** Synchronize Sankey right-side zone card hover with the aircraft blueprint segments. @param {object|null} zone @param {number|null} value @returns {void} */
  function handleHoverZone(zone, value) {
    setHoveredId(null);
    setHoveredZoneId(zone?.id ?? null);
    if (!zone) {onHoverHeat?.(null); return;}
    onHoverHeat?.({
      source: "heat",
      group: "zones",
      id: zone.id,
      zoneId: zone.id,
      zoneKey: zone.key,
      label: zone.label,
      power: value,
    });
  }

  return <section className="heat-breakdown" data-testid="heat-breakdown" aria-label="传热路径桑基流向">
    <header className="hb-card-head">
      <div className="hb-card-head-left">
        <h3 className="hb-card-title">传热路径桑基流向</h3>
        {caseResult?.opposite_sign_zones && <span className="hb-warn-pill">冷热需求相反</span>}
      </div>
      <div className="hb-card-tools">
        {caseSelectorSlot && <div className="hb-case-slot">{caseSelectorSlot}</div>}
        {netText && (
          <span className="hb-net-load" data-tone={netTone} aria-label={`净热载荷 ${netText}`}>
            <span className="hb-net-load-label">净载荷</span>
            <b>{netText}</b>
          </span>
        )}
        {onToggleExpand && (
          <AppTooltip label={expanded ? "还原并排" : "全宽放大"}>
            <Button
              variant="ghost"
              size="icon-xs"
              type="button"
              className="hb-head-icon-btn"
              data-testid="sankey-expand-btn"
              aria-label={expanded ? "还原并排" : "全宽放大"}
              aria-pressed={expanded}
              onClick={onToggleExpand}
            >
              {expanded ? <Minimize2 size={13}/> : <Maximize2 size={13}/>}
            </Button>
          </AppTooltip>
        )}
      </div>
    </header>
    <div className="hb-card-body">
      <SankeyDiagram {...{caseResult, sankey, rows, zones, hoveredId, hoveredZoneId, onSelectNode}} onHoverRow={handleHoverRow} onHoverZone={handleHoverZone}/>
      {caseResult?.sankey?.balance?.passed === false && <p className="heat-balance-warning" role="alert">热流守恒校验未通过，请检查分区传热与未计入项。</p>}
      <div className="heat-grid heat-axis">
        <div><span>← 散热</span><b>0 W</b><span>得热 →</span></div>
        <AppTooltip label="占比按各项热流绝对值之和计算。" side="top">
          <strong className="col-start-[-2] text-right">占比</strong>
        </AppTooltip>
      </div>
      {rows.map((row, index) => {
        const rowId = row.id || String(index), isHovered = hoveredId === rowId;
        return <Button variant="ghost" type="button" key={rowId} className={`heat-grid heat-row ${isHovered ? "is-hovered" : ""}`} data-heat-node={row.node_id} data-port={row.port}
          data-direction={row.power < 0 ? "negative" : row.power > 0 ? "positive" : "zero"} aria-label={`选择 ${row.displayLabel} ${signed(row.power)} W`} onMouseEnter={() => handleHoverRow(row, rowId)} onFocus={() => handleHoverRow(row, rowId)} onMouseLeave={() => handleHoverRow(null, null)} onBlur={() => handleHoverRow(null, null)} onClick={() => onSelectNode?.(row.node_id, row.port)}>
          <span className="heat-name">{row.displayLabel}</span><span className="heat-track" aria-hidden="true"><i style={{width: (peak ? magnitudes[index] / peak * 50 : 0) + "%"}}/></span>
          <span className="heat-reading"><b>{signed(row.power)} W</b>
            <small className="flex flex-wrap justify-end gap-x-2 gap-y-0.5">
              {zoneSummary(row, zones)}
            </small>
          </span>
          <strong className="heat-share">{sum && Number.isFinite(row.power) ? (100 * magnitudes[index] / sum).toFixed(1) + "%" : "—"}</strong>
        </Button>;
      })}
      {!rows.length && <p className="empty-state">当前工况暂无热流数据</p>}
      {transfers.length > 0 && <div className="heat-transfers"><b>舱间传热（净抵消）</b>{transfers.map((item, index) => <p key={index}>{displayText(item.from_label || item.from || item.source || "源温区")} → {displayText(item.to_label || item.to || item.target || "目标温区")}：{signed(item.value_w ?? item.value ?? item.total_w)} W</p>)}</div>}
      <div className="heat-excluded"><b>未计入项</b>{excluded.length ? excluded.map((item, index) =>
        <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1" key={index}>
          <span>{displayText(item.label) || "扩展热源"}</span><span>{excludedReason(item.reason)}</span><span>0 W</span>
          {Number.isFinite(item.total_w) && item.total_w !== 0 && <small>物理输出 {signed(item.total_w)} W</small>}
        </p>) : <p>无</p>}</div>
    </div>
  </section>;
}
