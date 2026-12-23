import React, {useState} from "react";
import {Info} from "lucide-react";
import {formatValue} from "./values";
import {displayText} from "./Formula";
import {SlidingTabContainer} from "./TabsBar";
import "./heat-breakdown.css";

const scopes = [["total_w", "整机"], ["cockpit_w", "驾驶舱"], ["cabin_w", "客舱"]];
const ZONES = [["cockpit_w", "驾驶舱"], ["cabin_w", "客舱"]];

/** Preserve residual signs without rounding a nonzero load to zero. @param {number} value */
function signed(value) {
  if (!Number.isFinite(value)) return "—";
  return (value > 0 ? "+" : value < 0 ? "−" : "") + formatValue(Math.abs(value), 1);
}

/** Encode signed heat flow into warm gain or cool loss stroke ink. @param {number} value */
function flowColor(value) {
  return value > 0 ? "#d47b0b" : value < 0 ? "#087da2" : "#5e757d";
}

/** Interactive multi-source to zone Sankey diagram synchronized with blueprint and canvas. @param {object} props */
function SankeyDiagram({caseResult, rows, scope, hoveredId, onHoverRow, onSelectNode}) {
  if (!rows.length) return null;
  const width = 560;
  const rowStep = 34;
  const topPad = 18;
  const height = Math.max(216, rows.length * rowStep + topPad * 2);
  const srcBarX = 166;
  const srcBarW = 7;
  const dstBoxX = 414;
  const dstBoxW = 136;
  const maxFlow = Math.max(1, ...rows.flatMap(r => [Math.abs(r.cockpit_w || 0), Math.abs(r.cabin_w || 0), Math.abs(r.total_w ?? r.value ?? 0)]));
  const zoneY = [Math.round(height * 0.30), Math.round(height * 0.72)];
  const ribbonStart = srcBarX + srcBarW + 2;
  const ribbonEnd = dstBoxX - 2;
  const c1 = Math.round(ribbonStart + (ribbonEnd - ribbonStart) * 0.44);
  const c2 = Math.round(ribbonStart + (ribbonEnd - ribbonStart) * 0.56);

  return <div className="sankey-card" data-testid="workflow-sankey">
    <div className="sankey-legend">
      <span><i style={{background: "#d47b0b"}}/>得热 / 制冷 (+)</span>
      <span><i style={{background: "#087da2"}}/>散热 / 加热 (-)</span>
      <small>点击或悬停流带联动蓝图与节点</small>
    </div>
    <svg className={`sankey-svg ${hoveredId ? "has-hover" : ""}`} viewBox={`0 0 ${width} ${height}`} role="img" aria-label="座舱分舱热流桑基图">
      {/* Curved Sankey ribbons */}
      {rows.map((row, index) => {
        const y = topPad + 14 + index * rowStep;
        const rowId = row.id || String(index);
        const total = row.total_w ?? row.value ?? 0;
        const isHovered = hoveredId === rowId;
        return <g key={"ribbon-" + rowId}
          className={`sankey-flow-group ${isHovered ? "is-hovered" : ""}`}
          data-sankey-node={row.node_id} data-port={row.port}
          onMouseEnter={() => onHoverRow(row, rowId)}
          onMouseLeave={() => onHoverRow(null, null)}
          onClick={() => onSelectNode?.(row.node_id, row.port)}>
          {ZONES.map(([zKey, zName], zIdx) => {
            const power = row[zKey] ?? (zIdx === 1 && row.cockpit_w != null ? total - row.cockpit_w : null);
            if (!Number.isFinite(power) || Math.abs(power) < 1e-6) return null;
            const targetY = zoneY[zIdx] + (index - (rows.length - 1) / 2) * 3.1;
            const strokeW = Math.max(2.2, Math.min(18, (Math.abs(power) / maxFlow) * 18));
            const scopeDim = scope !== "total_w" && scope !== zKey;
            return <path key={zKey}
              className={`sankey-ribbon ${scopeDim ? "is-scope-muted" : ""}`}
              d={`M ${ribbonStart} ${y} C ${c1} ${y}, ${c2} ${targetY}, ${ribbonEnd} ${targetY}`}
              fill="none" stroke={flowColor(power)} strokeWidth={strokeW} strokeLinecap="round">
              <title>{row.displayLabel} → {zName}：{signed(power)} W</title>
            </path>;
          })}
        </g>;
      })}
      {/* Source bars and labels */}
      {rows.map((row, index) => {
        const y = topPad + 14 + index * rowStep;
        const rowId = row.id || String(index);
        const total = row.power ?? row.total_w ?? row.value ?? 0;
        const isHovered = hoveredId === rowId;
        const color = flowColor(total);
        return <g key={"src-" + rowId}
          className={`sankey-source ${isHovered ? "is-hovered" : ""}`}
          role="button" tabIndex={0} aria-label={`${row.displayLabel} ${signed(total)} W`}
          onMouseEnter={() => onHoverRow(row, rowId)} onFocus={() => onHoverRow(row, rowId)}
          onMouseLeave={() => onHoverRow(null, null)} onBlur={() => onHoverRow(null, null)}
          onClick={() => onSelectNode?.(row.node_id, row.port)}
          onKeyDown={event => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onSelectNode?.(row.node_id, row.port);
            }
          }}>
          <rect x="2" y={y - 13} width={srcBarX + srcBarW - 2} height="26" rx="5" className="sankey-source-hit"/>
          <rect x={srcBarX} y={y - 10} width={srcBarW} height="20" rx="2.5" fill={color}/>
          <text x="8" y={y + 4} className="sankey-src-name">{row.displayLabel.slice(0, 7)}</text>
          <text x={srcBarX - 6} y={y + 4} textAnchor="end" className="sankey-src-val" fill={color}>{signed(total)} W</text>
        </g>;
      })}
      {/* Target zone collector cards (Cockpit & Cabin) */}
      {ZONES.map(([zKey, zName], zIdx) => {
        const value = caseResult?.[zKey];
        const color = flowColor(value ?? 0);
        const focused = scope === "total_w" || scope === zKey;
        return <g key={zKey} className={`sankey-zone ${focused ? "" : "is-scope-muted"}`} transform={`translate(${dstBoxX} ${zoneY[zIdx] - 28})`}>
          <rect width={dstBoxW} height="56" rx="8" className="sankey-zone-card"/>
          <rect x="0" y="0" width="5" height="56" rx="2.5" fill={color}/>
          <text x="16" y="23" className="sankey-zone-title">{zName}</text>
          <text x="16" y="43" className="sankey-zone-value" fill={color}>{signed(value)} W</text>
        </g>;
      })}
    </svg>
  </div>;
}

/** Compare applied heat contributions with an interactive Sankey diagram and signed breakdown. @param {object} props */
export function HeatBreakdown({caseResult, draft, onSelectNode, onHoverHeat}) {
  const [scope, setScope] = useState("total_w");
  const [hoveredId, setHoveredId] = useState(null);
  const {sources = [], excluded = []} = caseResult?.sankey ?? {};
  const rows = sources.map(source => {
    const node = draft?.nodes?.find(item => item.id === source.node_id);
    const displayLabel = displayText(source.label || node?.title) || "扩展热源";
    return {...source, displayLabel, power: source[scope] ?? (scope === "total_w" ? source.value : null)};
  });
  const magnitudes = rows.map(row => Number.isFinite(row.power) ? Math.abs(row.power) : 0);
  const sum = magnitudes.reduce((total, value) => total + value, 0);
  const peak = Math.max(0, ...magnitudes);

  /** Synchronize Sankey/list hover with the aircraft blueprint and canvas nodes. @param {object|null} row @param {string|null} rowId */
  function handleHoverRow(row, rowId) {
    setHoveredId(rowId);
    if (!row) {
      onHoverHeat?.(null);
      return;
    }
    onHoverHeat?.({source: "heat", nodeId: row.node_id, port: row.port || "", label: row.displayLabel, power: row.power});
  }

  return <section className="heat-breakdown" data-testid="heat-breakdown" aria-label="热流构成">
    <header><strong>{displayText(caseResult?.label) || "热流构成"}</strong>
      {caseResult?.opposite_sign_zones && <span>两舱冷热相反</span>}
    </header>
    <SlidingTabContainer activeKey={scope} variant="solid-pill" className="heat-scopes" role="group" aria-label="热流范围">
      {scopes.map(([id, label]) => <button type="button" key={id} data-heat-scope={id} aria-pressed={id === scope}
        onClick={() => setScope(id)}>{label}</button>)}
    </SlidingTabContainer>
    <SankeyDiagram {...{caseResult, rows, scope, hoveredId, onSelectNode}} onHoverRow={handleHoverRow}/>
    <div className="heat-grid heat-axis"><div><span>← 散热 / 加热 (-)</span><b>0 W</b><span>得热 / 制冷 (+) →</span></div></div>
    {rows.map((row, index) => {
      const rowId = row.id || String(index);
      const isHovered = hoveredId === rowId;
      return <button type="button" key={rowId} className={`heat-grid heat-row ${isHovered ? "is-hovered" : ""}`}
        data-heat-node={row.node_id}
        data-port={row.port} data-direction={row.power < 0 ? "negative" : row.power > 0 ? "positive" : "zero"}
        title={"选择" + row.displayLabel}
        onMouseEnter={() => handleHoverRow(row, rowId)} onFocus={() => handleHoverRow(row, rowId)}
        onMouseLeave={() => handleHoverRow(null, null)} onBlur={() => handleHoverRow(null, null)}
        onClick={() => onSelectNode?.(row.node_id, row.port)}>
        <span className="heat-name">{row.displayLabel}</span>
        <span className="heat-track" aria-hidden="true">
          <i style={{width: (peak ? magnitudes[index] / peak * 50 : 0) + "%"}}/>
        </span>
        <span className="heat-reading"><b>{signed(row.power)} W</b>
          <small>驾 {signed(row.cockpit_w)} / 客 {signed(row.cabin_w)}</small>
        </span>
        <strong className="heat-share">{sum && Number.isFinite(row.power) ? (100 * magnitudes[index] / sum).toFixed(1) + "%" : "/"}</strong>
      </button>;
    })}
    {!rows.length && <p className="empty-state">当前工况暂无热流数据</p>}
    <div className="heat-excluded"><b>未计入项</b>
      {excluded.length ? excluded.map((item, i) => <p key={i}>{displayText(item.label) || "扩展热源"} — {displayText(item.reason)} (0 W)
        {Number.isFinite(item.total_w) && item.total_w !== 0 && <small> / 物理输出 {signed(item.total_w)} W</small>}
      </p>) : <p>无</p>}
    </div>
    <footer><Info size={15}/>占比按所选范围内各项热流绝对值之和计算。</footer>
  </section>;
}
