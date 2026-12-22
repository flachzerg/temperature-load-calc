import React, {useState} from "react";
import {AlertTriangle, ArrowDown, ArrowUp, ArrowUpDown, Check, ExternalLink, Search, ThermometerSnowflake, ThermometerSun} from "lucide-react";
import {EnvelopePlot} from "./EnvelopePlot";
import {formatValue, formatWatts} from "./values";
import "./envelope.css";

/** Draw signed zone contributions without inventing a destination for missing splits. @param {object} props */
export function HeatFlowSankey({caseResult, onSelect}) {
  const sources = caseResult?.sankey?.sources || [];
  const zones = [["cockpit_w", "驾驶舱"], ["cabin_w", "客舱"]];
  const height = Math.max(254, sources.length * 34 + 18);
  const max = Math.max(1, ...sources.map(s => Math.abs(s.total_w ?? s.value)));
  const excluded = caseResult?.sankey?.excluded || [];
  return <div className="sankey-card" data-testid="workflow-sankey">
    <div className="sankey-card-header"><h3>热流分解</h3><span>{caseResult?.label}</span></div>
    {sources.length ? <svg className="sankey-svg" viewBox={`0 0 810 ${height}`} role="img" aria-label="分舱热流">
      {sources.map((row, i) => {
        const y = 22 + i * (height - 18) / sources.length;
        const total = row.total_w ?? row.value;
        return <g className="sankey-flow" key={row.id || i} onClick={() => onSelect(row, caseResult.scenario_id)}>
          <title>{row.label} / {formatWatts(total)}</title>
          <text x="5" y={y + 4}>{String(row.label || row.id).slice(0, 11)}</text>
          <text x="220" y={y + 4} textAnchor="end">{formatWatts(total)}</text>
          {zones.map(([key, name], j) => {
            const power = row[key] ?? (j === 1 && row.cockpit_w != null ? total - row.cockpit_w : null);
            const target = height * (j ? .72 : .28);
            if (power == null || !power) return null;
            return <path key={key} d={`M 232 ${y} C 376 ${y}, 448 ${target}, 570 ${target}`} fill="none"
              stroke={power < 0 ? "#1684a0" : j ? "#1d7a5f" : "#b56824"} opacity=".62"
              strokeWidth={Math.max(1.7, Math.min(22, Math.abs(power) / max * 22))}>
              <title>{name} / {formatWatts(power)}</title></path>;
          })}
        </g>;
      })}
      {zones.map(([key, name], i) => <g key={key} transform={`translate(570 ${height * (i ? .72 : .28)})`}>
        <rect y="-26" width="92" height="52" rx="8" fill="#eaf3f3" stroke="#63938f"/>
        <text x="46" y="4" textAnchor="middle">{name}</text><text x="108" y="4">{formatWatts(caseResult[key])}</text>
      </g>)}
    </svg> : <p className="empty-state">当前工况暂无热流数据</p>}
    <p className="sankey-hint">点击热流定位节点 {excluded.map(item => ` / ${item.label} ${item.reason}`)}</p>
  </div>;
}

const EXTREMES = [["ground_hot", "地面最热"], ["air_hot", "空中最热"], ["cold_extreme", "冷天最冷"]];
const COLUMNS = [
  ["altitude_m", "高度", "m"], ["t_skin_c", "蒙皮温度", "°C"], ["ua_total_w_k", "结构 UA", "W/K"],
  ["cockpit_w", "驾驶舱", "W"], ["cabin_w", "客舱", "W"], ["total_w", "总载荷", "W"],
];

/** Sort finite measurements first in either direction, preserving ties and undefined UA order.
 * @param {object} a @param {object} b @param {object} sort */
function compareCases(a, b, {key, direction}) {
  const validA = Number.isFinite(a[key]);
  const validB = Number.isFinite(b[key]);
  if (!validA || !validB) return Number(validB) - Number(validA);
  return (a[key] - b[key]) * direction;
}

/** Browse the full case set independently from the weather switches in the plot. @param {object} props */
function CaseMatrix({cases, currentCaseId, extremes, onPivot}) {
  const [filter, setFilter] = useState("");
  const [scope, setScope] = useState("all");
  const [sort, setSort] = useState(null);
  const extremeIds = new Set(EXTREMES.map(([key]) => extremes[key]?.scenario_id).filter(Boolean));
  const scopes = [
    ["all", "全部", cases],
    ["ground", "地面", cases.filter(item => item.mode === "ground")],
    ["flight", "空中", cases.filter(item => item.mode === "flight")],
    ["extreme", "极值", cases.filter(item => extremeIds.has(item.scenario_id))],
  ];
  const query = filter.trim().toLowerCase();
  const rows = scopes.find(([id]) => id === scope)[2].filter(item =>
    [item.label, item.scenario_id, item.weather, item.altitude_m].join(" ").toLowerCase().includes(query));
  if (sort) rows.sort((a, b) => compareCases(a, b, sort));

  return <section className="matrix-card" aria-label="工况矩阵">
    <header className="matrix-header">
      <h3>工况矩阵 <small>{rows.length} / {cases.length}</small></h3>
      <div className="em-filters" role="group" aria-label="工况范围">
        {scopes.map(([id, label, items]) => <button type="button" key={id} data-scope={id}
          aria-pressed={scope === id} onClick={() => setScope(id)}>{label} <b>{items.length}</b></button>)}
      </div>
      <label className="matrix-search"><Search size={15}/><input type="search" value={filter} onChange={event => setFilter(event.target.value)}
        placeholder="搜索工况、天气或高度" aria-label="筛选工况"/></label>
    </header>
    <div className="matrix-scroll"><table className="envelope-table">
      <thead><tr><th scope="col">工况</th><th scope="col">天气</th>
        {COLUMNS.map(([key, label, unit]) => {
          const direction = sort?.key === key ? sort.direction : 0;
          const Icon = direction === 1 ? ArrowUp : direction === -1 ? ArrowDown : ArrowUpDown;
          return <th key={key} scope="col" aria-sort={direction === 1 ? "ascending" : direction === -1 ? "descending" : "none"}>
            <button type="button" data-sort={key} onClick={() => setSort({key, direction: direction === 1 ? -1 : 1})}>
              {label} / {unit}<Icon size={13} aria-hidden="true"/>
            </button>
          </th>;
        })}
        <th scope="col">状态</th><th scope="col">操作</th></tr></thead>
      <tbody>{rows.map(item => <tr key={item.scenario_id} data-scenario-id={item.scenario_id} aria-current={item.scenario_id === currentCaseId}>
        <td><b>{item.label || item.scenario_id}</b></td><td>{item.weather || "—"}</td>
        <td>{formatValue(item.altitude_m, 2)}</td><td>{formatValue(item.t_skin_c, 2)}</td>
        <td>{Number.isFinite(item.ua_total_w_k) ? formatValue(item.ua_total_w_k, 2) : "/"}</td>
        <td>{formatWatts(item.cockpit_w)}</td><td>{formatWatts(item.cabin_w)}</td>
        <td><strong className={item.total_w < 0 ? "em-negative" : item.total_w > 0 ? "em-positive" : ""}>{formatWatts(item.total_w)}</strong></td>
        <td>{item.status === "passed" ? <Check size={15} aria-label="通过"/> : <AlertTriangle size={15} aria-label="警告"/>}</td>
        <td><button type="button" className="table-action" onClick={() => onPivot(item.scenario_id)}><ExternalLink size={13}/>画布透视</button></td>
      </tr>)}</tbody>
    </table>{!rows.length && <p className="empty-state">没有匹配的工况</p>}</div>
  </section>;
}

/** Link signed extremes, the envelope plot and the matrix to the same canvas focus. @param {object} props */
export function EnvelopeView({result, currentCaseId, onPivot}) {
  const cases = result?.cases || [];
  const extremes = result?.envelope_summary?.extremes || {};
  return <div className="workflow-envelope envelope-analysis" data-testid="workflow-envelope">
    <div className="envelope-kpis">{EXTREMES.map(([key, label]) => {
      const item = extremes[key];
      const available = Boolean(item?.scenario_id) && Number.isFinite(item.total_w);
      const Icon = key === "cold_extreme" ? ThermometerSnowflake : ThermometerSun;
      return <button type="button" key={key} className="envelope-kpi" data-extreme={key}
        disabled={!available} aria-current={available && item.scenario_id === currentCaseId}
        onClick={() => onPivot(item.scenario_id)}>
        <span><Icon size={17}/>{label}</span>
        <strong>{available ? formatWatts(item.total_w) : "无数据"}</strong>
        <small>{available && (item.label || item.scenario_id)}</small>
        {available && <ExternalLink size={14} aria-hidden="true"/>}
      </button>;
    })}</div>
    <EnvelopePlot cases={cases} currentCaseId={currentCaseId} extremes={extremes} onSelect={onPivot}/>
    <CaseMatrix cases={cases} currentCaseId={currentCaseId} extremes={extremes} onPivot={onPivot}/>
  </div>;
}
