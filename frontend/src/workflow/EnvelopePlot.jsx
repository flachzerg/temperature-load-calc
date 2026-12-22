import React, {useEffect, useRef, useState} from "react";
import {formatValue, formatWatts} from "./values";

const WEATHER_COLORS = new Map([
  ["冷天 -55", "#3153aa"], ["冷天 -49", "#1385ad"], ["ISA", "#107761"],
  ["ISA+25", "#9569ae"], ["ISA+35", "#c15e0a"], ["ISA+40", "#b53245"],
]);

/** Make a finite linear scale with readable ticks, centered for a constant domain.
 * @param {number[]} values @param {number} start @param {number} end @param {number} intervals */
function scale(values, start, end, intervals) {
  let low = Math.min(...values);
  let high = Math.max(...values);
  if (low === high) {
    const padding = Math.max(1, Math.abs(low) * .1);
    low -= padding;
    high += padding;
  }
  const raw = (high - low) / intervals;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5].find(n => n * power >= raw) ?? 10) * power;
  const ticks = [];
  for (let i = Math.ceil(low / step); i <= Math.floor(high / step); i++) ticks.push(i * step);
  return {ticks, at: value => start + (value - low) / (high - low) * (end - start)};
}

/** Keep the plot in CSS pixels so glyphs and labels stay legible as the workbench resizes.
 * @param {React.RefObject<HTMLDivElement>} ref */
function usePlotSize(ref) {
  const [size, setSize] = useState({width: 1000, height: 260});
  useEffect(() => {
    const observer = new ResizeObserver(([{contentRect}]) => {
      if (contentRect.width && contentRect.height) setSize(contentRect);
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

/** Describe a plotted case for both keyboard and pointer inspection. @param {object} item */
function details(item) {
  return [
    item.label || item.scenario_id,
    [item.mode === "ground" ? "地面" : "空中", formatValue(item.altitude_m, 2) + " m", item.weather].join(" / "),
    "蒙皮温度 " + formatValue(item.t_skin_c, 2) + " °C",
    "驾驶舱 " + formatWatts(item.cockpit_w),
    "客舱 " + formatWatts(item.cabin_w),
    "总载荷 " + formatWatts(item.total_w),
  ];
}

/** Draw a signed envelope with fixed axes across weather toggles. @param {object} props */
export function EnvelopePlot({cases = [], currentCaseId, extremes, onSelect}) {
  const [hidden, setHidden] = useState([]);
  const [mode, setMode] = useState(null);
  const [connect, setConnect] = useState(false);
  const [inspected, setInspected] = useState(null);
  const frame = useRef(null);
  const {width, height} = usePlotSize(frame);
  const points = cases.filter(item => Number.isFinite(item.altitude_m) && Number.isFinite(item.total_w));
  const colors = new Map([...new Set(points.map(item => item.weather))].map((weather, i) =>
    [weather, WEATHER_COLORS.get(weather) || `hsl(${i * 137.5} 58% 39%)`]));
  const visible = points.filter(item => (!mode || item.mode === mode) && !hidden.includes(item.weather));
  const extremeIds = new Set(Object.values(extremes || {}).map(item => item?.scenario_id).filter(Boolean));
  const series = new Map();
  if (connect) {
    for (const item of visible) {
      const key = `${item.mode}:${item.weather}`;
      if (!series.has(key)) series.set(key, []);
      series.get(key).push(item);
    }
  }

  const left = 64, right = width - 24, top = 16, bottom = height - 34;
  const x = scale(points.length ? points.map(item => item.altitude_m) : [0], left + 14, right - 14,
    Math.max(2, Math.min(12, Math.floor((right - left) / 84))));
  const y = scale([0, ...points.map(item => item.total_w)], bottom - 12, top + 12, Math.max(3, Math.floor((bottom - top) / 32)));
  const zero = y.at(0);
  const active = visible.find(item => item.scenario_id === inspected);

  return <section className="envelope-plot" data-testid="envelope-plot" aria-label="包线分布图">
    <header className="ep-header">
      <h3>包线分布 <small>{visible.length} / {points.length}</small></h3>
      <div className="ep-encoding" role="group" aria-label="单独查看模式">
        {[["ground", "地面"], ["flight", "空中"]].map(([id, label]) =>
          <button type="button" key={id} aria-pressed={mode === id} title={mode === id ? "显示两种模式" : "仅显示" + label}
            onClick={() => setMode(mode === id ? null : id)}>
            <i className={id === "ground" ? "ep-diamond" : "ep-circle"}/>{label}
          </button>)}
        <i className="ep-focus"/>当前工况 <i className="ep-extreme"/>极值
      </div>
      <label><input type="checkbox" checked={connect} onChange={event => setConnect(event.target.checked)}/>同模式同天气连线</label>
    </header>
    <div className="ep-legend" role="group" aria-label="天气系列">
      {[...colors].map(([weather, color]) => <button type="button" key={weather} aria-pressed={!hidden.includes(weather)}
        style={{"--series": color}} onClick={() => setHidden(previous => previous.includes(weather)
          ? previous.filter(name => name !== weather) : [...previous, weather])}>
        <i/>{weather || "未指定天气"}
      </button>)}
      {(hidden.length > 0 || mode) && <button type="button" onClick={() => { setMode(null); setHidden([]); }}>显示全部</button>}
    </div>
    <div className="ep-axis">
      <b>总热载荷 / W</b><span>正值制冷</span><span>负值采暖</span>
    </div>
    <div className="ep-frame" ref={frame}>
      {points.length > 0 && <svg width="100%" height="100%" role="group" aria-label="高度与有符号总热载荷">
        <rect x={left} y={top} width={right - left} height={zero - top} fill="#fffbf4"/>
        <rect x={left} y={zero} width={right - left} height={bottom - zero} fill="#f2f9fc"/>
        {x.ticks.map(tick => <g key={tick}>
          <line x1={x.at(tick)} x2={x.at(tick)} y1={top} y2={bottom}/>
          <text x={x.at(tick)} y={bottom + 15} textAnchor="middle">{formatValue(tick, 3)}</text>
        </g>)}
        {y.ticks.map(tick => <g key={tick} className={tick === 0 ? "ep-zero" : undefined}>
          <line x1={left} x2={right} y1={y.at(tick)} y2={y.at(tick)}/>
          <text x={left - 8} y={y.at(tick) + 4} textAnchor="end">{tick === 0 ? "0 W" : formatValue(tick, 3)}</text>
        </g>)}
        <text x={(left + right) / 2} y={height - 1} textAnchor="middle">高度 / m</text>
        {[...series].map(([key, items]) => items.length > 1 && <polyline key={key} data-series={key}
          stroke={colors.get(items[0].weather)} fill="none" strokeOpacity=".65" strokeWidth="1.5"
          points={items.sort((a, b) => a.altitude_m - b.altitude_m).map(item =>
            `${x.at(item.altitude_m)},${y.at(item.total_w)}`).join(" ")}/>)}
        {visible.map(item => {
          const id = item.scenario_id;
          const current = id === currentCaseId;
          const extreme = extremeIds.has(id);
          return <g key={id} className="ep-point" data-scenario-id={id} data-mode={item.mode}
            data-extreme={extreme} aria-current={current} role="button" tabIndex={0} aria-label={details(item).join("，")}
            transform={`translate(${x.at(item.altitude_m)} ${y.at(item.total_w)})`} fill={colors.get(item.weather)}
            onMouseEnter={() => setInspected(id)} onMouseLeave={() => setInspected(null)}
            onFocus={() => setInspected(id)} onBlur={() => setInspected(null)} onClick={() => onSelect(id)}
            onKeyDown={event => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onSelect(id);
              }
              if (event.key === "Escape") setInspected(null);
            }}>
            {extreme && <circle className="ep-extreme" r="10.5"/>}
            {current && <circle className="ep-focus" r="7.5"/>}
            <circle r="6" fill="transparent"/>
            {item.mode === "ground" ? <path className="ep-marker" d="M0 -6 6 0 0 6 -6 0Z"/> : <circle className="ep-marker" r="4.5"/>}
          </g>;
        })}
      </svg>}
      {!visible.length && <p className="ep-empty">{points.length ? "当前筛选下没有可显示的工况" : "暂无包线数据"}</p>}
      {active && <div role="tooltip" className="ep-tooltip" style={{
        left: x.at(active.altitude_m) < width / 2 ? x.at(active.altitude_m) + 14 : "auto",
        right: x.at(active.altitude_m) >= width / 2 ? width - x.at(active.altitude_m) + 14 : "auto",
        top: Math.max(0, Math.min(y.at(active.total_w) - 68, height - 148)),
      }}>{details(active).map((line, index) => <span key={index}>{line}</span>)}</div>}
    </div>
  </section>;
}
