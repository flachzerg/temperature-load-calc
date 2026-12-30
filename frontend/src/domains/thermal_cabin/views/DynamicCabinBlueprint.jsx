import React, {useMemo, useState} from "react";
import {ArrowDown, ArrowUp, ChartPie, ChevronDown, ChevronUp, Columns3, PanelsLeftBottom, Ruler, SeparatorVertical} from "lucide-react";
import {Button} from "@/components/ui/button";
import {AppTooltip} from "../../../workbench/ui/AppTooltip";
import {AircraftBlueprint} from "../../../workflow/AircraftBlueprint";
import {AircraftElevation, buildBlueprintSpec} from "../blueprint";
import {fmt, geometry} from "../geometry/model";
import {pickEntity} from "../geometry/selection";

/** Distinguish adjacent zones by a golden-angle hue step. @param {number} index */
function color(index) {
  return `hsl(${(185 + 137.508 * index) % 360} 74% 70%)`;
}

/** Display signed powers with a consistent into-cabin convention. @param {number} power */
function watts(power) {
  return `${power > 0 ? "+" : ""}${fmt(power, 1)} W`;
}

/** Allocate horizontal label lanes without altering physical station positions. @param {object[]} items */
function lanes(items) {
  const ends = [];
  for (const row of items) {
    let lane = ends.findIndex(end => end < row.x - row.half);
    if (lane === -1) lane = ends.length;
    row.lane = lane;
    ends[lane] = row.x + row.half;
  }
  return Math.max(1, ends.length);
}

/** Draw the horizontal physical station ruler inside the geometry editor (schematic only, zero cartoon fuselage).
 * @param {object} props */
export function StationDrawing({model, resolved, compact, current, active, onPick, onHover, stale}) {
  const {frames, byId, segments, length} = geometry(model, resolved);
  if (!(length > 0) || !segments.some(s => s.length > 0)) return <EmptyGeometry/>;
  const zones = model.zones ?? [];
  const span = Math.max(compact ? 350 : 660, frames.length * 25, segments.length * (compact ? 60 : 92));
  const pad = Math.max(compact ? 26 : 90, ...frames.map(frame => 8 + String(frame.label || frame.id).length * 6));
  const width = span + pad * 2;
  const x0 = frames.length ? frames[0].x_m : 0;
  const x = frame => pad + (frame.x_m - x0) * span / (length || 1);
  const marks = frames.map(frame => ({...frame, x: x(frame), half: 5 + 5 * String(frame.label || frame.id).length}));
  const top = 18 + lanes(marks) * 15;
  const sections = segments.filter(s => s.length > 0).map(s => {
    const left = x(s.left);
    const right = x(s.right);
    const power = current?.final_totals?.by_segment?.[s.id] ?? current?.physical_outputs?.segments?.[s.id]?.heat_w;
    return {...s, x: (left + right) / 2, leftX: left, size: right - left, power};
  }).sort((a, b) => a.leftX - b.leftX);
  const tracks = [];
  for (const row of sections) {
    let index = tracks.findIndex(stop => stop <= row.leftX);
    if (index === -1) index = tracks.length;
    row.track = index;
    tracks[index] = row.leftX + row.size;
  }
  const pitch = compact ? 36 : 70;
  const bottom = top + Math.max(1, tracks.length) * pitch;
  const partitions = (model.bulkheads ?? model.partitions ?? []).filter(p => byId.has(p.frame_id)).map(p =>
    ({...p, x: x(byId.get(p.frame_id)), half: 10})).sort((a, b) => a.x - b.x);
  const height = bottom + 19 + lanes(partitions) * 16;
  const gross = sections.reduce((sum, s) => sum + s.gross, 0);
  const net = sections.reduce((sum, s) => sum + s.net, 0);

  /** Bind a physical entity to mouse and keyboard navigation. @param {string} group @param {object} row @param {string} label */
  function events(group, row, label) {
    const pick = () => onPick?.(group, row);
    const hover = () => onHover?.(group, row);
    const clear = () => onHover?.(null, null);
    return {
      role: "button",
      tabIndex: 0,
      "aria-label": label,
      "data-cad-part": row.id,
      className: "tc-pick",
      "aria-pressed": active === row.id,
      onClick: pick,
      onMouseEnter: hover,
      onMouseLeave: clear,
      onFocus: hover,
      onBlur: clear,
      onKeyDown: event => {
        if (["Enter", " "].includes(event.key)) {
          event.preventDefault();
          pick();
        }
      },
    };
  }

  return (
    <>
      <div className="tc-row tc-metrics">
        <AppTooltip text="隔框总数"><span><Columns3/>{frames.length}</span></AppTooltip>
        <AppTooltip text="首末框间距"><span><Ruler/>{fmt(length)} m</span></AppTooltip>
        <AppTooltip text="净面积及其占总面积的比例"><span><ChartPie/>{fmt(net, 2)} m² {gross > 0 && `(${fmt(net / gross * 100, 1)}%)`}</span></AppTooltip>
        <AppTooltip text="隔板数"><span><SeparatorVertical/>{partitions.length}</span></AppTooltip>
        <AppTooltip text="启用的地板"><span><PanelsLeftBottom/>{sections.reduce((sum, s) => sum + s.floors.length, 0)}</span></AppTooltip>
        {stale && <strong>上次计算</strong>}
      </div>
      <div className="tc-scroll">
        <svg className="tc-sheet" viewBox={`0 0 ${width} ${height}`} style={{minWidth: width * 0.84}}
          role="group" aria-label="机身框站位与舱段剖面">
          <line
            x1={pad}
            y1={(top + bottom) / 2}
            x2={pad + span}
            y2={(top + bottom) / 2}
            stroke="var(--wb-blueprint-accent)"
            strokeWidth="0.6"
            strokeDasharray="10 3 2 3"
            opacity="0.45"
          />
          {sections.map(s => {
            const index = zones.findIndex(z => z.id === s.zone_id);
            const tone = color(index);
            const y = top + s.track * pitch;
            const name = s.name || s.id;
            const panes = s.windows.reduce((sum, w) => sum + w.count, 0);
            const label = [
              name,
              zones[index]?.name,
              `${s.left.label} → ${s.right.label}`,
              `${fmt(s.length)} m`,
              panes && `${panes} 片透明面`,
              `${fmt(s.net, 2)} m²`,
              Number.isFinite(s.power) && watts(s.power),
            ].filter(Boolean).join(" ");
            const fit = Math.max(0, Math.floor((s.size - 10) / 10));
            return (
              <AppTooltip key={s.id} text={label}>
                <g {...events("segments", s, label)} style={{color: tone}}>
                  <rect x={s.leftX} y={y} width={s.size} height={pitch} fill={tone} fillOpacity=".14" stroke={tone} className="tc-zone"/>
                  <rect x={s.leftX} y={y + 1} width={s.size * (s.gross ? s.net / s.gross : 0)} height="3" fill={tone}/>
                  {fit > 0 && <text x={s.x} y={y + (compact ? 21 : 26)} fill={tone}>{name.length > fit ? `${name.slice(0, fit - 1)}…` : name}</text>}
                  {!compact && panes > 0 && (
                    <g fill="var(--wb-thermal-cold)" fillOpacity=".22" stroke="var(--wb-thermal-cold)" strokeWidth="0.6">
                      {Array.from({length: Math.min(panes, Math.floor(s.size / 12))}, (_, i) => {
                        const slots = Math.min(panes, Math.floor(s.size / 12));
                        return <rect key={i} x={s.leftX + (i + 0.5) * s.size / slots - 2.5} y={y + 6} width="5" height="7" rx="2"/>;
                      })}
                    </g>
                  )}
                  {!compact && Number.isFinite(s.power) && (
                    <g color={s.power > 0 ? "var(--wb-thermal-hot)" : "var(--wb-thermal-cold)"}>
                      {s.power !== 0 && (
                        <path transform={`translate(${s.x - (s.size > 88 ? 36 : 0)} ${y + 44}) scale(1 ${Math.sign(s.power)})`}
                          d="M0 -8V8M-4 4L0 8L4 4" stroke="currentColor" strokeWidth="1.6" fill="none"/>
                      )}
                      {s.size > 88 && <text x={s.x + 6} y={y + 48}>{watts(s.power)}</text>}
                    </g>
                  )}
                  {!!s.floors.length && <path d={`M${s.leftX} ${y + pitch - 8}h${s.size}m0 4h${-s.size}`} stroke="var(--wb-thermal-hot)" strokeOpacity="0.8" strokeWidth="1.6"/>}
                </g>
              </AppTooltip>
            );
          })}
          {marks.map(frame => {
            const label = `${frame.label || frame.id} ${fmt(frame.x_m)} m`;
            const y = top - 14 - frame.lane * 15;
            return (
              <React.Fragment key={frame.id}>
                <path d={`M${frame.x} ${y + 4} V${bottom}`} stroke="var(--wb-blueprint-ink)" opacity={active === frame.id ? 0.85 : 0.25} pointerEvents="none"/>
                <AppTooltip text={label}>
                  <g {...events("frames", frame, label)} data-cad-frame={frame.label}>
                    <rect x={frame.x - frame.half} y={y - 11} width={frame.half * 2} height="15" fill="transparent"/>
                    <text x={frame.x} y={y} fill="var(--wb-blueprint-ink)">{frame.label || frame.id}</text>
                  </g>
                </AppTooltip>
              </React.Fragment>
            );
          })}
          {partitions.map(row => {
            const y = bottom + 9 + row.lane * 16;
            const label = [
              row.name || row.id,
              byId.get(row.frame_id).label,
              ({interzone: "舱间隔板", specified: "指定边温", exterior: "外端隔板"})[row.kind ?? "exterior"],
            ].join(" ");
            return (
              <AppTooltip key={row.id} text={label}>
                <g {...events("bulkheads", row, label)} transform={`translate(${row.x} 0)`}>
                  <path d={`M0 ${top - 4} V${bottom}`} stroke={row.kind === "interzone" ? "var(--wb-blueprint-accent)" : "var(--wb-thermal-hot)"} strokeWidth="3.2"/>
                  <path d={`M0 ${bottom}V${y}`} stroke="var(--wb-ink-muted)"/>
                  <path d={`M0 ${y - 5}l5.5 5.5 -5.5 5.5 -5.5 -5.5Z`} fill={row.kind === "interzone" ? "var(--wb-blueprint-accent)" : "var(--wb-thermal-hot)"}/>
                </g>
              </AppTooltip>
            );
          })}
        </svg>
      </div>
      {!compact && (
        <div className="tc-row tc-legend">
          {sections.filter(s => s.size <= 88 && Number.isFinite(s.power)).map(s => (
            <span key={`segment:${s.id}`} style={{color: color(zones.findIndex(z => z.id === s.zone_id))}}>
              {s.name || s.id} {watts(s.power)}
            </span>
          ))}
          {zones.map((zone, i) => {
            const power = current?.final_totals?.by_zone?.[zone.id];
            const Icon = power > 0 ? ArrowDown : ArrowUp;
            return (
              <span key={zone.id} style={{color: color(i)}}>
                {zone.name || zone.label || zone.id}
                {Number.isFinite(power) && <>{power !== 0 && <Icon/>}{watts(power)}</>}
              </span>
            );
          })}
        </div>
      )}
    </>
  );
}

/** Describe the minimum data for a physical drawing. @returns {React.JSX.Element} */
function EmptyGeometry() {
  return <p className="ab-empty" role="status">请先添加有间距的隔框和舱段</p>;
}

/** Route v2 handoff aircraft to AircraftBlueprint and v3/vnext-1 aircraft to the unified parametric blueprint.
 * @param {object} props
 * @returns {React.JSX.Element} */
export function DynamicCabinBlueprint(props) {
  if (props.project.physics_profile !== "parametric_cabin_v1") {
    return <AircraftBlueprint {...props}/>;
  }
  return <ParametricOverview {...props}/>;
}

/** Compact deep-navy floating aerospace CAD elevation with collapsible pill header (no fullscreen modal).
 * @param {object} props
 * @returns {React.JSX.Element} */
function ParametricOverview({project, resolved, current, stale, target, onSelectNode, onHoverPart, embedded = false, expanded = false}) {
  const [collapsed, setCollapsed] = useState(false);
  const [selected, setSelected] = useState(null);
  const [hover, setHover] = useState(null);
  const nodes = project.workflow?.nodes ?? [];

  /** Resolve each part against this workflow's instance IDs, including historical single-step projects.
   * @param {string} group @returns {string|undefined} */
  function nodeForPart(group) {
    const type = {
      segments: "parametric.geometry",
      frames: "parametric.geometry",
      layer_stacks: "parametric.wall",
      bulkheads: "parametric.floor_bulkhead",
      floors: "parametric.floor_bulkhead",
      windows: "parametric.glazing_solar",
    }[group];
    return (nodes.find(node => node.type === type) ?? nodes.find(node => node.type === "thermal.parametric"))?.id;
  }

  const spec = useMemo(() => buildBlueprintSpec(project, {resolved, current}), [project, resolved, current]);
  const ready = !spec.empty && spec.lengthM > 0 && spec.segments.some(s => s.length_m > 0);
  const power = current?.total_w ?? current?.final_totals?.total_w;
  const reading = hover?.label ?? (Number.isFinite(power) ? watts(power) : `${spec.frames.length} 框`);
  const isCold = Number.isFinite(power) && power < 0 && !hover?.label;
  const activeId = hover?.part ?? target?.part ?? target?.id ?? selected;

  return (
    <section
      className={`tc tc-overview ab-root left-rail-blueprint ${embedded ? "is-embedded" : ""}`}
      aria-label="座舱结构蓝图"
      data-testid="aircraft-blueprint"
      data-cad-layout="horizontal"
      data-collapsed={embedded ? false : collapsed}
    >
      {!embedded && (
        <header className="tc-cad-tools ab-bar">
          <div className="ab-readout">
            <span className="tc-cad-readout ab-readout-title">
              {stale && current ? `上次 ${reading}` : reading}
            </span>
            {ready && Number.isFinite(spec.lengthM) && spec.lengthM > 0 && !hover?.label && Number.isFinite(power) && (
              <span className={`ab-readout-meta ${isCold ? "is-cold" : ""}`}>{fmt(spec.lengthM, 1)} m</span>
            )}
          </div>
          <AppTooltip label={collapsed ? "展开蓝图" : "收起蓝图"} side="bottom">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="ab-bar-btn"
              data-testid="toggle-aircraft-blueprint"
              aria-label={collapsed ? "展开" : "收起"}
              aria-expanded={!collapsed}
              onClick={() => {
                setHover(null);
                onHoverPart?.(null);
                setCollapsed(v => !v);
              }}
            >
              {collapsed ? <ChevronDown size={13}/> : <ChevronUp size={13}/>}
            </Button>
          </AppTooltip>
        </header>
      )}
      {(embedded || !collapsed) && (
        <div className="ab-viewport">
          {ready ? (
            <AircraftElevation
              spec={spec}
              variant={embedded && expanded ? "detail" : "card"}
              current={current}
              activeId={activeId}
              interactive
              onHoverPart={(group, row, label) => {
                const next = row ? {source: "blueprint", nodeId: nodeForPart(group), group, part: row.id, id: row.id, label} : null;
                setHover(next);
                onHoverPart?.(next);
              }}
              onPickPart={(group, row) => {
                setSelected(row.id);
                const nodeId = nodeForPart(group);
                const inGeometry = ["segments", "frames", "bulkheads", "windows"].includes(group);
                if (inGeometry) pickEntity(project.model, group, row.id);
                if (nodeId) onSelectNode?.(nodeId, undefined, inGeometry ? row.id : undefined);
              }}
            />
          ) : (
            <EmptyGeometry/>
          )}
          {embedded && (
            <div className="ab-readout ab-embedded-readout">
              <span className="tc-cad-readout ab-readout-title">
                {stale && current ? `上次 ${reading}` : reading}
              </span>
              {ready && Number.isFinite(spec.lengthM) && spec.lengthM > 0 && !hover?.label && Number.isFinite(power) && (
                <span className={`ab-readout-meta ${isCold ? "is-cold" : ""}`}>{fmt(spec.lengthM, 1)} m</span>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
