import React, {useEffect, useMemo, useRef, useState} from "react";
import {ChevronDown, Layers, Maximize2, Minimize2, RotateCcw} from "lucide-react";
import {
  AppTooltip, Button, Checkbox, Label, Popover, PopoverContent, PopoverTrigger,
} from "@/design-system/index.js";
import {displayText} from "./Formula";
import {
  defaultCamera, envelopeModel, extremeLabels, layoutLabels, normalizeCamera, parametricZAxes, projectPoints,
  projection, xAxes, zAxes,
} from "./envelopeModel";
import {WorkflowSelect} from "./Select";
import {SlidingTabContainer} from "./TabsBar";
import {formatValue} from "./values";
import {useThemeTokens} from "../design-system/themes/ThemeProvider";

const presets = { "3d": "3D 透视", xz: "温度-热量", yz: "海拔-热量", xy: "温度-海拔" };
const compactPresets = { "3d": "3D", xz: "T-Q", yz: "H-Q", xy: "T-H" };
const ticks = [0, .25, .5, .75, 1];

/** Encode signed load as a warm or cool ink. @param {number} v @param {{hot: string, cold: string, neutral: string}} palette */
function ink(v, palette) {
  return v > 0 ? palette.hot : v < 0 ? palette.cold : palette.neutral;
}

/** Convert a projected point list to SVG coordinates. @param {object[]} points */
function coords(points) {
  return points.map(p => p.x + "," + p.y).join(" ");
}

/** Place a coordinate in the plane normal to the given axis. @param {number} axis @param {number} k @param {number} u @param {number} v */
function plane(axis, k, u, v) {
  const xyz = [u, v];
  xyz.splice(axis, 0, k);
  return xyz;
}

/** Draw the far coordinate walls, dropping edge-on walls in orthographic views. @param {object} props */
function Grid({project, walls, hidden}) {
  return walls.map((k, axis) => {
    if (hidden !== undefined && axis !== hidden) return null;
    const at = (u, v) => project(plane(axis, k, u, v));
    return <g className="ev-grid" key={axis}>
      <polygon points={coords([at(0, 0), at(1, 0), at(1, 1), at(0, 1)])}/>
      {ticks.map(t => <React.Fragment key={t}>
        <polyline points={coords([at(t, 0), at(t, 1)])}/>
        <polyline points={coords([at(0, t), at(1, t)])}/>
      </React.Fragment>)}
    </g>;
  });
}

/** Label a visible cube edge in its projected orientation. @param {object} props */
function Axis({project, axis, base, model, vertical, view, yaw}) {
  const at = t => project(base.map((v, i) => i === axis ? t : v));
  const from = at(0), to = at(1), mid = at(.5);
  const [lo, hi] = model.bounds[axis];
  let angle = Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI;
  if (angle > 90) angle -= 180;
  if (angle < -90) angle += 180;
  const side = !vertical && view === "3d" ? (axis === 0 ? (yaw < 0 ? 1 : -1) : yaw < 0 ? -1 : 1) : 0;
  const x = mid.x - (vertical ? 74 : -side * 12), y = mid.y + (vertical ? 0 : 54);
  return <g className="ev-axis">
    <polyline points={coords([from, to])}/>
    {ticks.map(t => {
      const p = at(t);
      const value = lo * (1 - t) + hi * t;
      const dx = vertical ? -10 : side * 10;
      const dy = vertical ? 5 : side ? 21 : 22;
      const anchor = vertical ? "end" : side < 0 ? "end" : side > 0 ? "start" : "middle";
      return <g key={t} transform={"translate(" + p.x + " " + p.y + ")"}>
        <line x2={vertical ? -6 : 0} y2={vertical ? 0 : 6}/>
        <text x={dx} y={dy} textAnchor={anchor}>
          {Math.abs(value) >= 1e6 ? value.toExponential(1) : formatValue(value, 2)}
        </text>
      </g>;
    })}
    <text className="ev-axis-title" textAnchor="middle" transform={"translate(" + x + " " + y + ") rotate(" + angle + ")"}>{model.axes[axis]}</text>
  </g>;
}

/** Show a unit-correct zero slice only when zero belongs to the data interval. @param {object} props */
function ZeroPlane({project, model, ua, view}) {
  const points = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => project([x, y, model.zero]));
  const left = points.reduce((a, b) => a.x < b.x ? a : b);
  return <g className="ev-zero" data-testid="envelope-zero-plane">
    <polygon points={coords(points)}/>
    <text x={left.x + 10} y={left.y + (view === "xy" ? -12 : -10)}>
      {ua ? "零热导基准面" : "零热流基准面"} Z = 0 {model.unit}
    </text>
  </g>;
}

/** Render the cube in painter order, retaining true anchors for offset targets. @param {object} props */
function Drawing({camera, model, layers, winners, currentCaseId, hover, onHover, onPivot, ua}) {
  const themeTokens = useThemeTokens();
  const palette = themeTokens.thermal;
  const primaryColor = themeTokens.brand.primary;
  const project = projection(camera);
  const {view, yaw, pitch} = camera;
  const hidden = {xy: 2, xz: 1, yz: 0}[view];
  const walls = [yaw < 0 ? 1 : 0, 1, pitch < 0 ? 1 : 0];
  const visible = p => layers[p.row.mode];
  const points = projectPoints(model.points.filter(visible), project);
  const byId = new Map(points.map(p => [p.id, p]));
  const labels = Object.entries(extremeLabels).map(([key, label]) =>
    ({key, label, point: byId.get(winners[key]?.scenario_id)})).filter(item => item.point);
  const marked = new Set(labels.map(item => item.point.id));
  for (const p of points) {
    if (p.clipped) labels.push({key: "clip-" + p.id, label: p.value > 0 ? "超出上限" : "低于下限", point: p});
  }
  const active = byId.get(hover);
  const faces = layers.surface ? model.triangles.filter(face => visible(face[0])).map(face => {
    const vertices = face.map(p => project(p.xyz));
    return {vertices, depth: vertices.reduce((sum, p) => sum + p.depth, 0), value: face.reduce((sum, p) => sum + p.value / 3, 0)};
  }).sort((a, b) => a.depth - b.depth) : [];
  return <>
    <Grid {...{project, walls, hidden}}/>
    {faces.map(({vertices, value}, i) => <polygon key={i} className="ev-face" points={coords(vertices)}
      fill={ink(value, palette)} stroke={ink(value, palette)} fillOpacity={.12 + .26 * Math.min(1, Math.abs(value) / (Math.max(...model.bounds[2].map(Math.abs)) || 1))}/>)}
    {layers.zero && model.zero !== null && <ZeroPlane {...{model, project, ua, view}}/>}
    {model.tracks.filter(track => visible(track[0])).map(track => <polyline className="ev-track" key={track[0].id}
      data-mode={track[0].row.mode} points={coords(track.map(p => project(p.xyz)))}/>)}
    {hidden !== 0 && <Axis {...{model, project, view, yaw}} axis={0} base={[0, 0, walls[2]]}/>}
    {hidden !== 1 && <Axis {...{model, project, view, yaw}} axis={1} vertical={view === "xy"}
      base={[view === "xy" ? 0 : 1 - walls[0], 0, walls[2]]}/>}
    {hidden !== 2 && <Axis {...{model, project, view, yaw}} axis={2} base={[0, yaw < 0 && view === "3d" ? 1 : 0, 0]} vertical/>}
    {active && layers.feet && walls.map((wall, i) => {
      const foot = project(active.xyz.map((value, axis) => i === axis ? wall : value));
      return <g className="ev-foot" key={i}>
        <polyline points={coords([active, active.anchor, foot])}/><circle cx={foot.x} cy={foot.y} r="3"/>
      </g>;
    })}
    {layoutLabels(labels).map(({key, label, point, x, y}) => {
      const onLeft = point.x > x + 40;
      const anchorX = onLeft ? x + 136 : x + 2;
      const anchorY = y + 21;
      const textX = onLeft ? x + 130 : x + 8;
      const textAnchor = onLeft ? "end" : "start";
      return <g className="ev-tag" key={key} style={{color: ink(point.value, palette)}}>
        <line x1={point.x} y1={point.y} x2={anchorX} y2={anchorY}/>
        <circle className="ev-tag-dot" cx={anchorX} cy={anchorY} r="2.2"/>
        <text x={textX} y={y + 16} textAnchor={textAnchor}>{label}</text>
        <text x={textX} y={y + 33} textAnchor={textAnchor}>{point.value > 0 ? "+" : ""}{Math.abs(point.value) >= 1e6 ?
          point.value.toExponential(3) : formatValue(point.value, 1)} {model.unit}</text>
      </g>;
    })}
    {points.map(p => {
      const selected = p.id === hover || p.id === currentCaseId;
      const r = selected || marked.has(p.id) ? 7 : 4.6;
      return <g key={p.id} tabIndex={0} role="button" data-scenario-id={p.id} data-mode={p.row.mode}
        className="ev-point" aria-label={displayText(p.row.label) + " " + p.value + " " + model.unit} aria-current={selected}
        onPointerEnter={() => onHover(p.id)} onPointerLeave={() => onHover(null)}
        onFocus={() => onHover(p.id)} onBlur={() => onHover(null)} onClick={() => onPivot(p.id)}
        onKeyDown={e => {if (e.key === "Enter" || e.key === " ") {e.preventDefault(); onPivot(p.id);}}}>
        <circle cx={p.x} cy={p.y} r="8" fill="transparent"/>
        {selected && <circle cx={p.x} cy={p.y} r="11" className="ev-ring"/>}
        {p.row.mode === "ground"
          ? <rect x={p.x - r} y={p.y - r} width={r * 2} height={r * 2} rx="1.6" fill={selected ? primaryColor : ink(p.value, palette)}/>
          : <circle cx={p.x} cy={p.y} r={r} fill={selected ? primaryColor : ink(p.value, palette)}/>}
      </g>;
    })}
  </>;
}

/** Keep engineering details on the opposite side of the pointer. @param {object} props */
function PointCard({point, ua}) {
  const row = point.row;
  const hasLegacyZones = Number.isFinite(row.cockpit_w) || Number.isFinite(row.cabin_w);
  const hasParametricParts = Number.isFinite(row.wall_w) || Number.isFinite(row.floor_bulkhead_w) || Number.isFinite(row.glazing_solar_w);
  const passed = row.status === "passed" || row.status === "solved" || (!row.status && Number.isFinite(row.total_w));
  return <div className="ev-tooltip ds-hover-card" role="tooltip" style={point.x > 400 ? {left: "4%"} : {right: "4%"}}>
    <strong>{displayText(row.label)}</strong>
    <span>环境 {formatValue(row.ambient_c, 2)} °C　海拔 {formatValue(row.altitude_m, 2)} m{Number.isFinite(row.t_skin_c) ? `　蒙皮 ${formatValue(row.t_skin_c, 2)} °C` : ""}</span>
    {hasLegacyZones ? (
      <span>总载荷 <b>{formatValue(row.total_w, 1)} W</b>　驾驶舱 {formatValue(row.cockpit_w, 1)} W　客舱 {formatValue(row.cabin_w, 1)} W</span>
    ) : hasParametricParts ? (
      <span>总载荷 <b>{formatValue(row.total_w, 1)} W</b>　外壁 {formatValue(row.wall_w, 1)} W　地板隔板 {formatValue(row.floor_bulkhead_w, 1)} W　舷窗与日照 {formatValue(row.glazing_solar_w, 1)} W</span>
    ) : (
      <span>总载荷 <b>{formatValue(row.total_w, 1)} W</b></span>
    )}
    {ua && <span>整机传热系数 UA {row.ua_total_w_k} W/K</span>}
    <span>{passed ? "已收敛" : "未收敛"}{row.opposite_sign_zones && "　冷热需求相反"}{row.small_delta_t && "　小温差"}</span>
  </div>;
}

/** Render an interactive SVG surface with local drag preview and parent-owned camera memory. @param {object} props */
export function Envelope3D({
  children,
  rows,
  winners,
  currentCaseId,
  camera,
  onCameraChange,
  hover,
  onHover,
  onPivot,
  cardMode = false,
  expanded = false,
  onToggleExpand = null,
}) {
  const [x, setX] = useState("ambient_c");
  const [z, setZ] = useState("total_w");
  const [robust, setRobust] = useState(true);
  const [layers, setLayers] = useState({surface: true, zero: true, ground: true, flight: true, feet: true});
  const [local, setLocal] = useState(defaultCamera);
  const [preview, setPreview] = useState(null);
  const drag = useRef(null), svg = useRef(null), suppressClick = useRef(false);
  const cam = normalizeCamera(preview ?? camera ?? local);
  const availableZAxes = useMemo(() => {
    const solved = rows.filter(row => !row.pending);
    const hasLegacy = solved.some(row => Number.isFinite(row.cockpit_w) || Number.isFinite(row.cabin_w) || Number.isFinite(row.ua_total_w_k));
    if (hasLegacy || !solved.length) return zAxes;
    const picked = {total_w: parametricZAxes.total_w};
    for (const [key, label] of Object.entries(parametricZAxes)) {
      if (key !== "total_w" && solved.some(row => Number.isFinite(row[key]))) picked[key] = label;
    }
    return picked;
  }, [rows]);
  const activeZ = Object.hasOwn(availableZAxes, z) ? z : "total_w";
  const model = useMemo(() => envelopeModel(rows, {x, z: activeZ, robust}), [rows, x, activeZ, robust]);
  const ua = activeZ === "ua_total_w_k";
  const active = model.points.find(p => p.id === hover && layers[p.row.mode]);
  const counts = rows.filter(row => !row.pending);
  const toggles = {surface: "包络曲面", zero: ua ? "零热导面" : "零热流面",
    ground: "地面 " + counts.filter(p => p.mode === "ground").length,
    flight: "空中 " + counts.filter(p => p.mode === "flight").length, feet: "垂足投影"};

  /** Commit complete camera objects for both controlled and legacy callers. @param {object} next */
  function commit(next) {
    const value = normalizeCamera(next);
    setLocal(value);
    onCameraChange?.(value);
  }

  useEffect(() => {
    const element = svg.current;
    /** Prevent the outer workspace from scrolling while zooming the drawing. @param {WheelEvent} event */
    function wheel(event) {
      event.preventDefault();
      if (!drag.current) commit({...cam, zoom: cam.zoom * Math.exp(-event.deltaY * .0015)});
    }
    element.addEventListener("wheel", wheel, {passive: false});
    return () => element.removeEventListener("wheel", wheel);
  });

  /** Defer pointer capture to the stable SVG container until drag movement exceeds jitter. @param {React.PointerEvent} event */
  function start(event) {
    if (event.button !== 0 || drag.current) return;
    suppressClick.current = false;
    drag.current = {id: event.pointerId, x: event.clientX, y: event.clientY, cam};
  }

  /** Ignore click jitter before leaving an orthographic preset and capturing on the SVG root. @param {React.PointerEvent} event */
  function move(event) {
    const start = drag.current;
    if (!start || event.pointerId !== start.id) return;
    const dx = event.clientX - start.x, dy = event.clientY - start.y;
    if (!start.next && Math.hypot(dx, dy) < 4) return;
    if (!start.next && svg.current?.setPointerCapture) {
      try {
        svg.current.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointer events without an active browser pointer can still drag in-element.
      }
    }
    const {view, yaw, pitch} = start.cam;
    start.next = normalizeCamera({view: "3d", zoom: start.cam.zoom,
      yaw: (view === "3d" ? yaw : view === "yz" ? 85 : 0) + dx * .38,
      pitch: (view === "3d" ? pitch : view === "xy" ? 85 : 0) + dy * .34});
    suppressClick.current = true;
    setPreview(start.next);
  }

  /** Publish only finished drags to avoid rebuilding the workbench per pixel. @param {React.PointerEvent} event */
  function end(event) {
    const active = drag.current;
    if (!active || event.pointerId !== active.id) return;
    drag.current = null;
    setPreview(null);
    if (svg.current?.hasPointerCapture?.(event.pointerId)) {
      try {
        svg.current.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore if capture was already implicitly released on pointerup.
      }
    }
    if (active.next && event.type === "pointerup") commit(active.next);
  }

  const activePresets = cardMode ? compactPresets : presets;

  return <section className="ev-plot envelope-analysis" data-card-mode={cardMode ? "true" : undefined} aria-label="三维包络" data-testid="envelope-3d">
    {children}
    <header className="ev-card-head">
      <div className="ev-card-head-row">
        <h3 className="ev-card-title">工况热负荷三维图</h3>
        <div className="ev-card-head-actions">
          <AppTooltip label="重置视角">
            <Button variant="ghost" size="icon-xs" type="button" className="ev-head-icon-btn"
              aria-label="重置视角" onClick={() => commit(defaultCamera)}>
              <RotateCcw size={13}/>
            </Button>
          </AppTooltip>
          {onToggleExpand && <AppTooltip label={expanded ? "还原并排" : "全宽放大"}>
            <Button variant="ghost" size="icon-xs" type="button" className="ev-head-icon-btn"
              data-testid="envelope-expand-btn" aria-label={expanded ? "还原并排" : "全宽放大"}
              aria-pressed={expanded} onClick={onToggleExpand}>
              {expanded ? <Minimize2 size={13}/> : <Maximize2 size={13}/>}
            </Button>
          </AppTooltip>}
        </div>
      </div>
      <div className="ev-card-tools">
        <WorkflowSelect aria-label="Z 轴" compact className="ev-axis-select" value={activeZ}
          options={Object.entries(availableZAxes).map(([key, label]) => ({value: key, label: "Z 轴 " + label}))}
          onChange={setZ}/>
        <WorkflowSelect aria-label="X 轴" compact className="ev-axis-select" value={x}
          options={Object.entries(xAxes).map(([key, label]) => ({value: key, label: "X 轴 " + label}))}
          onChange={setX}/>
        <SlidingTabContainer activeKey={cam.view} variant="pill" className="ev-segments">{Object.entries(activePresets).map(([view, label]) =>
          <Button variant="ghost" size="xs" type="button" key={view} aria-pressed={cam.view === view}
            aria-label={presets[view]} data-view={view}
            onClick={() => commit({...defaultCamera, view, zoom: cam.zoom})}>{label}</Button>)}</SlidingTabContainer>
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="outline" size="xs" type="button" className="ev-layers-trigger" aria-label="图层设置">
              <Layers size={12}/>
              <span>图层</span>
              <ChevronDown size={11}/>
            </Button>
          </PopoverTrigger>
          <PopoverContent className="ev-layers-popover" align="end" data-testid="envelope-layers-popover" aria-label="三维图层显示配置">
            <div className="ev-layers-list">
              {Object.entries(toggles).map(([key, label]) =>
                <Label key={key} className="ev-layer-item">
                  <Checkbox checked={layers[key]} data-layer={key}
                    onCheckedChange={checked => setLayers(prev => ({...prev, [key]: checked === true}))}/>
                  <span>{label}</span>
                </Label>)}
            </div>
            {ua && <div className="ev-layers-scale">
              <span className="ev-layers-scale-label">UA 纵轴缩放</span>
              <SlidingTabContainer activeKey={robust ? "robust" : "full"} variant="pill" className="ev-segments">
                <AppTooltip label="限制小温差极值对纵轴的拉伸">
                  <Button variant="ghost" size="xs" type="button" aria-pressed={robust} onClick={() => setRobust(true)}>忽略异常尖峰</Button>
                </AppTooltip>
                <Button variant="ghost" size="xs" type="button" aria-pressed={!robust} onClick={() => setRobust(false)}>全范围缩放</Button>
              </SlidingTabContainer>
            </div>}
          </PopoverContent>
        </Popover>
      </div>
    </header>
    <div className="ev-stage">
      <svg ref={svg} viewBox="0 0 800 580" data-view={cam.view} data-yaw={cam.yaw} data-pitch={cam.pitch} data-zoom={cam.zoom}
        aria-label="温度、海拔与热载荷坐标系" onPointerDown={start} onPointerMove={move} onPointerUp={end}
        onPointerCancel={end} onLostPointerCapture={end} onClickCapture={event => {
          if (event.detail && suppressClick.current) event.stopPropagation();
        }}>
        {!!model.points.length && <Drawing {...{model, layers, winners, currentCaseId, onHover, onPivot, ua}}
          camera={cam} hover={preview ? null : hover}/>}
      </svg>
      {active && !preview && <PointCard point={{...active, ...projection(cam)(active.xyz)}} ua={ua}/>}
      {!model.points.length && <div className="ev-empty">{ua ? "当前工况无法计算传热系数 UA" : "暂无已计算的工况"}
        {ua && <Button variant="outline" size="sm" type="button" onClick={() => setZ("total_w")}>切回整机热载荷</Button>}</div>}
    </div>
  </section>;
}
