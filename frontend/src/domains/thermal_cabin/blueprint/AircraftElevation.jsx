import React, {useId, useMemo} from "react";
import {fmt} from "../geometry/model.js";
import {buildBlueprintSpec} from "./spec.js";
import {clamp, computeElevationLayout} from "./geometry.js";
import {
  buildBulkheadDomePath,
  buildCabinWindows,
  buildCanopyDetail,
  buildEmpennagePaths,
  buildEngineNacellePaths,
  buildFuselageOML,
  buildWindshieldPanes,
  buildWingFairingPaths,
  r2,
} from "./paths.js";
import "./aeroBlueprint.css";

/** Format signed thermal power consistently (positive = into cabin).
 * @param {number} power
 * @returns {string} */
function wattsLabel(power) {
  return `${power > 0 ? "+" : ""}${fmt(power, 1)} W`;
}

/** Render the subtle ISO drafting frame corner ticks for detail sheets.
 * @param {{width: number, height: number}} box */
function CornerMarks({box}) {
  const m = 6;
  const k = 10;
  const w = box.width;
  const h = box.height;
  return (
    <g className="ab-corner-mark" aria-hidden="true">
      <path d={`M ${m} ${m + k} V ${m} H ${m + k}`}/>
      <path d={`M ${w - m - k} ${m} H ${w - m} V ${m + k}`}/>
      <path d={`M ${m} ${h - m - k} V ${h - m} H ${m + k}`}/>
      <path d={`M ${w - m - k} ${h - m} H ${w - m} V ${h - m - k}`}/>
    </g>
  );
}

/** Render static fuselage structural projections (empennage, wing fairing, airfoil root, engine nacelle).
 * @param {{layout: object}} props */
function AirframeProjection({layout}) {
  const empennage = useMemo(() => buildEmpennagePaths(layout), [layout]);
  const wing = useMemo(() => buildWingFairingPaths(layout), [layout]);
  const nacelle = useMemo(() => buildEngineNacellePaths(layout), [layout]);

  return (
    <g className="ab-airframe-proj" fill="none" pointerEvents="none">
      {/* Vertical stabilizer + dorsal fin fillet */}
      <path className="ab-proj-fill ab-l1" d={empennage.fin}/>
      <path className="ab-l3" d={empennage.rudderLine}/>
      {/* Tailplane (T-tail bullet fairing or conventional aft h-stab) */}
      {empennage.bullet && <path className="ab-proj-fill ab-l2" d={empennage.bullet}/>}
      <path className="ab-proj-fill ab-l2" d={empennage.hstab}/>

      {/* Trailing wing planform hint + belly wing-to-body fairing + supercritical root airfoil */}
      {wing.wingHint && <path className="ab-l3" strokeDasharray="4 2.5" d={wing.wingHint}/>}
      <path className="ab-proj-fill ab-l2" d={wing.fairing}/>
      <path className="ab-l3" d={wing.airfoil}/>

      {/* Engine nacelle (underwing or aft-fuselage pylon mounted) */}
      {nacelle && (
        <g>
          <path className="ab-proj-fill ab-l2" d={nacelle.pylon}/>
          <path className="ab-proj-fill ab-l1" d={nacelle.nacelle}/>
          <path className="ab-l3" d={nacelle.cowlSeam}/>
          <path className="ab-l2" d={nacelle.nozzle}/>
        </g>
      )}
    </g>
  );
}

/** Render outer fuselage mold line, canopy/windshield glazing, floor beam, doors, bulkheads, and real cabin windows.
 * @param {{layout: object, glassGradId: string, interactive?: boolean}} props */
function FuselageStructure({layout, glassGradId, interactive}) {
  const {
    airframe,
    pressFront,
    pressAft,
    top,
    bottom,
    cy,
    radius,
    floorTopY,
    floorBottomY,
    spans,
    partitions,
    variant,
  } = layout;

  const oml = useMemo(() => buildFuselageOML(layout), [layout]);
  const canopy = useMemo(() => (airframe === "canopy" ? buildCanopyDetail(layout) : null), [layout, airframe]);
  const windshield = useMemo(() => buildWindshieldPanes(layout), [layout]);
  const windowGroups = useMemo(() => buildCabinWindows(layout), [layout]);
  const frontDome = useMemo(() => buildBulkheadDomePath(pressFront, top + (airframe === "canopy" ? radius * 0.14 : 0), bottom, -1), [pressFront, top, bottom, airframe, radius]);
  const aftDome = useMemo(() => buildBulkheadDomePath(pressAft, top, bottom, 1), [pressAft, top, bottom]);

  const floorSpans = spans.filter(s => s.hasFloor);
  const doorW = clamp(radius * 0.38, 3.8, 9.5);
  const doorH = clamp((bottom - top) * 0.56, 8, 28);
  const doorY = top + (bottom - top) * 0.18;

  // Determine unique interior partition x positions (excluding outer pressure domes).
  const internalDividerXs = [...new Set(
    [
      ...spans.flatMap(s => [s.x1, s.x2]),
      ...partitions.map(p => p.x),
    ].filter(x => x > pressFront + 1 && x < pressAft - 1),
  )];

  return (
    <g className="ab-fuselage" fill="none">
      {/* Main fuselage outer mold line (L1) with subtle theme-reactive interior fill */}
      <path className="ab-hull-fill ab-l1" d={oml}/>

      {/* Faint longitudinal crown & lower belly reference lines */}
      <path
        className="ab-l3"
        strokeOpacity="0.45"
        d={`M ${r2(pressFront)} ${r2(top + (bottom - top) * 0.18)} H ${r2(pressAft)}`}
        pointerEvents="none"
      />

      {/* Double-line 0.30D structural floor beam under segments with airtight floors */}
      {floorSpans.map(s => (
        <g key={`floor-geom-${s.id}`} pointerEvents="none">
          <rect
            className="ab-floor-band"
            x={r2(s.x1)}
            y={r2(floorTopY)}
            width={r2(Math.max(1, s.x2 - s.x1))}
            height={r2(Math.max(1.8, floorBottomY - floorTopY))}
          />
          <line className="ab-floor-flange" x1={r2(s.x1)} y1={r2(floorTopY)} x2={r2(s.x2)} y2={r2(floorTopY)}/>
          <line className="ab-floor-flange" x1={r2(s.x1)} y1={r2(floorBottomY)} x2={r2(s.x2)} y2={r2(floorBottomY)}/>
        </g>
      ))}

      {/* Internal structural divider lines at segment/partition boundaries (L2) */}
      {internalDividerXs.map((x, idx) => (
        <line
          key={`div-${idx}`}
          className="ab-l2"
          strokeOpacity="0.58"
          x1={r2(x)}
          y1={r2(top)}
          x2={r2(x)}
          y2={r2(bottom)}
          pointerEvents="none"
        />
      ))}

      {/* Spherical dome pressure bulkheads (4/3 sagitta) at front & aft pressurized limits */}
      <g pointerEvents="none">
        <path className="ab-dome-fill" d={frontDome.dome}/>
        <path className="ab-l1" d={frontDome.arc}/>
        <path className="ab-dome-fill" d={aftDome.dome}/>
        <path className="ab-l1" d={aftDome.arc}/>
      </g>

      {/* Passenger/service doors near pressurized ends (non-canopy) */}
      {airframe !== "canopy" && pressAft - pressFront > doorW * 5 && (
        <g pointerEvents="none">
          <rect className="ab-door" x={r2(pressFront + doorW * 0.48)} y={r2(doorY)} width={r2(doorW)} height={r2(doorH)} rx={r2(doorW * 0.25)}/>
          <rect className="ab-door" x={r2(pressAft - doorW * 1.48)} y={r2(doorY)} width={r2(doorW)} height={r2(doorH)} rx={r2(doorW * 0.25)}/>
        </g>
      )}

      {/* Cockpit canopy or 3-pane slanted windshield */}
      {canopy ? (
        <g pointerEvents="none">
          <path className="ab-glass-fill" fill={`url(#${glassGradId})`} d={canopy.glass}/>
          <path className="ab-l2" d={canopy.ribs}/>
        </g>
      ) : (
        <g pointerEvents="none">
          {windshield.map((pane, idx) => (
            <React.Fragment key={`ws-${idx}`}>
              <path className="ab-glass-fill" fill={`url(#${glassGradId})`} d={pane.d}/>
              {variant !== "catalog" && <path className="ab-glass-glint" d={pane.glint}/>}
            </React.Fragment>
          ))}
        </g>
      )}

      {/* Cabin stadium/racetrack windows (real count per side, anti-smudge decimated on narrow spans) */}
      {airframe !== "canopy" && !interactive && windowGroups.map(group => (
        <g key={`win-${group.key}`} data-panes={group.totalPanes} pointerEvents="none">
          {group.positions.map((cx, i) => (
            <ellipse
              key={i}
              className="ab-glass-fill"
              cx={r2(cx)}
              cy={r2(group.cy)}
              rx={r2(group.rx)}
              ry={r2(group.ry)}
            />
          ))}
        </g>
      ))}
      {airframe !== "canopy" && interactive && windowGroups.map(group => (
        <g key={`win-vis-${group.key}`} data-panes={group.totalPanes} pointerEvents="none">
          {group.positions.map((cx, i) => (
            <React.Fragment key={i}>
              <ellipse
                className="ab-glass-fill"
                cx={r2(cx)}
                cy={r2(group.cy)}
                rx={r2(group.rx)}
                ry={r2(group.ry)}
              />
              {variant === "detail" && (
                <line
                  className="ab-glass-glint"
                  x1={r2(cx - group.rx * 0.4)}
                  y1={r2(group.cy - group.ry * 0.45)}
                  x2={r2(cx + group.rx * 0.35)}
                  y2={r2(group.cy + group.ry * 0.35)}
                />
              )}
            </React.Fragment>
          ))}
        </g>
      ))}

      {/* Subtle centerline mark inside cabin nose-tail datum (CL) */}
      <line
        className="ab-cl"
        strokeDasharray="12 3 2 3"
        vectorEffect="non-scaling-stroke"
        x1={r2(Math.max(8, layout.noseTipX - 6))}
        y1={r2(cy)}
        x2={r2(Math.min(layout.box.width - 6, layout.tailTipX + 6))}
        y2={r2(cy)}
        pointerEvents="none"
      />
      {variant !== "catalog" && (
        <text className="ab-cl-text" x={r2(Math.max(5, layout.noseTipX - 10))} y={r2(cy + 2)}>CL</text>
      )}
    </g>
  );
}

/** Render 3-tier frame ruler ticks + overall fuselage length L dimension line.
 * @param {{layout: object, showAllTickLines?: boolean}} props */
function StationRuler({layout, showAllTickLines = true}) {
  const {ticks, box, bottom, start, end, lengthM, variant} = layout;
  const rulerY = bottom + (variant === "detail" ? 12 : variant === "card" ? 7 : 4);
  const t1End = box.tickBottom;
  const t2End = rulerY + (t1End - rulerY) * 0.68;
  const t3End = rulerY + (t1End - rulerY) * 0.38;

  return (
    <g className="ab-station-ruler" pointerEvents="none">
      {/* Datum ruler baseline */}
      <line className="ab-l3" x1={r2(start)} y1={r2(rulerY)} x2={r2(end)} y2={r2(rulerY)}/>

      {/* 3-tier frame ticks: Tier 1 long+labeled, Tier 2 mid+smart-label, Tier 3 short faint */}
      {ticks.map(({frame, x, tier, text, showLabel}) => {
        if (!showAllTickLines && tier === 3) return null;
        const y2 = tier === 1 ? t1End : tier === 2 ? t2End : t3End;
        const opacity = tier === 1 ? 0.95 : tier === 2 ? 0.72 : 0.36;
        return (
          <g key={`tick-${frame.id}`}>
            <line
              className={tier === 1 ? "ab-l2" : "ab-l3"}
              strokeOpacity={opacity}
              x1={r2(x)}
              y1={r2(rulerY - (tier === 1 ? 2 : 0.8))}
              x2={r2(x)}
              y2={r2(y2)}
            />
            {showLabel && (
              <text
                className="ab-tick-text"
                x={r2(x)}
                y={r2(box.labelY)}
                fontSize={r2(box.tickFont * 0.88)}
                fill={tier === 1 ? "var(--wb-blueprint-ink)" : "var(--wb-ink-muted)"}
              >
                {text}
              </text>
            )}
          </g>
        );
      })}

      {/* Overall length L dimension line */}
      {lengthM > 0 && (
        <g>
          <line className="ab-l3" x1={r2(start)} y1={r2(box.labelY + 2)} x2={r2(start)} y2={r2(box.dimY + 4)}/>
          <line className="ab-l3" x1={r2(end)} y1={r2(box.labelY + 2)} x2={r2(end)} y2={r2(box.dimY + 4)}/>
          <line className="ab-l3" x1={r2(start)} y1={r2(box.dimY)} x2={r2(end)} y2={r2(box.dimY)}/>
          <path d={`M ${r2(start)} ${r2(box.dimY)} l 4 -1.6 v 3.2 Z M ${r2(end)} ${r2(box.dimY)} l -4 -1.6 v 3.2 Z`} fill="var(--wb-ink-muted)"/>
          <rect
            x={r2((start + end) / 2 - (variant === "detail" ? 36 : 25))}
            y={r2(box.dimY - 5)}
            width={variant === "detail" ? 72 : 50}
            height={variant === "detail" ? 11 : 10}
            fill="var(--wb-blueprint-bg)"
          />
          <text
            className="ab-dim-text"
            x={r2((start + end) / 2)}
            y={r2(box.dimTextY)}
            fontSize={variant === "detail" ? 9.5 : variant === "card" ? 7.6 : 7.0}
          >
            {`L ${fmt(lengthM)} m`}
          </text>
        </g>
      )}
    </g>
  );
}

/** Render interactive overlays for v3 and vnext-1 station-based models.
 * @param {object} props */
function ParametricOverlay({layout, current, activeId, onHoverPart, onPickPart}) {
  const {spec, spans, partitions, ticks, top, bottom, stationX, floorTopY, floorBottomY} = layout;
  const zones = spec.zones ?? [];

  function bind(group, row, label) {
    const pick = () => onPickPart?.(group, row);
    const hover = () => onHoverPart?.(group, row, label);
    const clear = () => onHoverPart?.(null, null, "");
    return {
      role: "button",
      tabIndex: 0,
      "aria-label": label,
      "aria-pressed": activeId === row.id,
      "data-cad-part": row.id,
      "data-cad-group": group,
      className: `ab-part tc-cad-pick ${activeId === row.id ? "is-active" : ""}`,
      onClick: pick,
      onMouseEnter: hover,
      onMouseLeave: clear,
      onFocus: hover,
      onBlur: clear,
      onKeyDown: event => {
        if (["Enter", " "].includes(event.key)) {
          event.preventDefault();
          event.stopPropagation();
          pick();
        }
      },
    };
  }

  return (
    <g className="ab-interactive-layer">
      {/* Segment lanes (respecting overlapping left/right split -> upper/lower tracks) */}
      {spans.map(row => {
        const zone = zones.find(z => z.id === row.zone_id);
        const power = row.heatW ?? current?.final_totals?.by_segment?.[row.id] ?? current?.physical_outputs?.segments?.[row.id]?.heat_w;
        const panes = (row.windows ?? []).reduce((n, w) => n + (w.count ?? 0), 0);
        const leftF = spec.frames.find(f => f.id === row.start_frame_id);
        const rightF = spec.frames.find(f => f.id === row.end_frame_id);
        const label = [
          row.name || row.id,
          Number.isFinite(power) && wattsLabel(power),
          zone?.name,
          leftF && rightF ? `${leftF.label} → ${rightF.label}` : "",
          `${fmt(row.length_m)} m`,
          panes ? `${panes} 窗` : "",
          Number.isFinite(row.net_m2) ? `${fmt(row.net_m2, 2)} m²` : "",
        ].filter(Boolean).join(" ");

        const colCount = Math.max(1, row.colCount ?? 1);
        const col = row.col ?? 0;
        const height = (bottom - top - 2) / colCount;
        const y = top + 1 + height * col;
        const width = Math.max(1, row.x2 - row.x1);
        const stack = spec.layer_stacks?.find(item => item.id === row.layer_stack_id);
        const segWins = (row.windows ?? []).filter(w => w.count > 0);
        const segFloors = row.floors ?? [];

        return (
          <React.Fragment key={row.id}>
            <g {...bind("segments", row, label)}>
              <rect
                className="tc-zone"
                x={r2(row.x1)}
                y={r2(y)}
                width={r2(width)}
                height={r2(height)}
                fill="transparent"
                stroke={colCount > 1 ? "var(--wb-ink-muted)" : "none"}
                strokeWidth="0.7"
                strokeDasharray={colCount > 1 ? "3 2" : undefined}
              />
            </g>
            {stack && (
              <g {...bind("layer_stacks", stack, `${row.name || row.id} 外壁 ${stack.name || stack.id}`)}>
                <rect className="ab-skin-band" x={r2(row.x1)} y={r2(y - 1.6)} width={r2(width)} height="3.2" fillOpacity="0.16" stroke="none"/>
              </g>
            )}
            {segWins.map((pane, idx) => (
              <g key={pane.id} {...bind("windows", pane, `${pane.name || "透明面"} ${pane.count} 片`)}>
                <rect
                  x={r2(row.x1 + (idx * width) / segWins.length)}
                  y={r2(y + height * 0.2)}
                  width={r2(width / segWins.length)}
                  height={r2(height * 0.26)}
                  fill="var(--wb-thermal-cold)"
                  fillOpacity="0.1"
                  rx="1"
                />
              </g>
            ))}
            {segFloors.map((fl, idx) => (
              <g key={fl.id} {...bind("floors", fl, fl.name || "气密地板")}>
                <rect
                  x={r2(row.x1 + (idx * width) / segFloors.length)}
                  y={r2(colCount > 1 ? y + height * 0.72 : floorTopY)}
                  width={r2(width / segFloors.length)}
                  height={r2(colCount > 1 ? height * 0.24 : Math.max(2.6, floorBottomY - floorTopY))}
                  fill="var(--wb-thermal-hot)"
                  fillOpacity="0.1"
                />
              </g>
            ))}
          </React.Fragment>
        );
      })}

      {/* Bulkheads / partitions (stacked vertically when co-located on one frame) */}
      {partitions.map(row => {
        const frame = spec.frames.find(f => f.id === row.frame_id);
        const kindLabel = ({interzone: "舱间隔板", specified: "指定边温", exterior: "外端隔板"})[row.kind ?? "exterior"] ?? "隔板";
        const label = `${row.name || row.id} FR.${frame?.label ?? row.frame_id} ${kindLabel}`;
        const colCount = Math.max(1, row.colCount ?? 1);
        const col = row.col ?? 0;
        const height = (bottom - top) / colCount;
        const y = top + col * height;
        return (
          <g key={row.id} {...bind("bulkheads", row, label)}>
            <rect className="ab-bulkhead-hit" x={r2(row.x - 3)} y={r2(y)} width="6" height={r2(height)} fill="transparent"/>
            <path d={`M ${r2(row.x - 2)} ${r2(y)} h 4 l -2 2.4 Z`} fill="var(--wb-blueprint-accent)"/>
          </g>
        );
      })}

      {/* Every real frame hit target (non-uniform stationing preserved) */}
      {ticks.map(({frame, x}, idx) => {
        const prevX = idx > 0 ? ticks[idx - 1].x : x - 5;
        const nextX = idx + 1 < ticks.length ? ticks[idx + 1].x : x + 5;
        const lx = Math.max((prevX + x) / 2, x - 6);
        const rx = Math.min((nextX + x) / 2, x + 6);
        const label = `FR.${frame.label ?? frame.id} ${fmt(frame.x_m)} m`;
        const isHit = activeId === frame.id;
        return (
          <g
            key={frame.id}
            {...bind("frames", frame, label)}
            data-cad-frame={frame.label ?? frame.id}
          >
            <rect x={r2(lx)} y={r2(bottom)} width={r2(Math.max(0.2, rx - lx))} height={r2(layout.box.tickBottom - bottom + 6)} fill="transparent"/>
            {isHit && (
              <>
                <line stroke="var(--wb-blueprint-accent)" strokeWidth="1.25" x1={r2(x)} y1={r2(top)} x2={r2(x)} y2={r2(bottom)} pointerEvents="none"/>
                <circle className="ab-frame-dot" cx={r2(x)} cy={r2(bottom)} r="2.2" pointerEvents="none"/>
              </>
            )}
          </g>
        );
      })}

      {/* Active frame vertical locator when target references a station ID */}
      {stationX.has(activeId) && (
        <line
          stroke="var(--wb-blueprint-accent)"
          strokeWidth="1.15"
          x1={r2(stationX.get(activeId))}
          y1={r2(top)}
          x2={r2(stationX.get(activeId))}
          y2={r2(bottom)}
          pointerEvents="none"
        />
      )}
    </g>
  );
}

/** Render interactive overlays for legacy v2 handoff aircraft preserving all subsystem IDs.
 * @param {object} props */
function LegacyInteractiveOverlay({layout, activeParts, activeFrame, partEvents}) {
  const {spec, spans, ticks, top, bottom, cy, radius, pressFront, pressAft, floorTopY, floorBottomY} = layout;
  const isOn = part => Boolean(activeParts?.has(part));
  const cockpitSeg = spans.find(s => s.aggregate === "cockpit") ?? spans[0];
  const floorSeg = spans.find(s => s.hasFloor) ?? spans[Math.min(2, spans.length - 1)];
  const aftSeg = spans.at(-1);
  const firstFrame = spec.frames[0]?.id;
  const lastFrame = spec.frames.at(-1)?.id;
  const frontPartId = `partition-b${firstFrame}`;
  const aftPartId = `partition-b${lastFrame}`;
  const frontDome = buildBulkheadDomePath(pressFront, top, bottom, -1);
  const aftDome = buildBulkheadDomePath(pressAft, top, bottom, 1);
  const windshield = buildWindshieldPanes(layout);
  const cabinWinGroups = buildCabinWindows(layout);
  const equipmentEnabled = spec.loads?.equipmentEnabled !== false;
  const hasSingleFrame = activeFrame != null && activeFrame !== "";

  const bindPart = part => (partEvents ? partEvents(part) : {});

  return (
    <g className="ab-interactive-layer">
      {/* Pressurized cabin envelope */}
      <g className={`ab-part ab-envelope ${isOn("envelope") ? "is-active" : ""}`} data-cad-part="envelope" {...bindPart("envelope")}>
        <rect className="ab-envelope-rect" x={r2(pressFront)} y={r2(top)} width={r2(pressAft - pressFront)} height={r2(bottom - top)} rx="2"/>
      </g>

      {/* Segments A..D along horizontal axis */}
      {spans.map(seg => {
        const partId = seg.legacyPartId ?? `seg-${seg.id}`;
        const midX = (seg.x1 + seg.x2) / 2;
        const labelY = top - 9;
        return (
          <g
            key={seg.id}
            className={`ab-part ${isOn(partId) ? "is-active" : ""}`}
            data-cad-part={partId}
            {...bindPart(partId)}
          >
            <rect
              className="ab-seg-hit tc-zone"
              x={r2(seg.x1 + 0.5)}
              y={r2(top + 2.5)}
              width={r2(Math.max(2, seg.x2 - seg.x1 - 1))}
              height={r2(Math.max(4, bottom - top - 5))}
              fill="transparent"
              stroke="none"
            />
            <line className="ab-l3" x1={r2(seg.x1 + 1)} y1={r2(labelY + 3)} x2={r2(seg.x2 - 1)} y2={r2(labelY + 3)}/>
            <line className="ab-l3" x1={r2(seg.x1)} y1={r2(labelY + 1)} x2={r2(seg.x1)} y2={r2(labelY + 5)}/>
            <line className="ab-l3" x1={r2(seg.x2)} y1={r2(labelY + 1)} x2={r2(seg.x2)} y2={r2(labelY + 5)}/>
            <text className="ab-seg-label" x={r2(midX)} y={r2(labelY)}>{seg.id}</text>
          </g>
        );
      })}

      {/* Upper & lower net skin insulation bands */}
      <g className={`ab-part ${isOn("skin") ? "is-active" : ""}`} data-cad-part="skin" {...bindPart("skin")}>
        <rect className="ab-skin-band" x={r2(pressFront)} y={r2(top)} width={r2(pressAft - pressFront)} height="3.2"/>
        <rect className="ab-skin-band" x={r2(pressFront)} y={r2(bottom - 3.2)} width={r2(pressAft - pressFront)} height="3.2"/>
        <line className="ab-skin-outer" x1={r2(pressFront)} y1={r2(top)} x2={r2(pressAft)} y2={r2(top)}/>
        <line className="ab-skin-outer" x1={r2(pressFront)} y1={r2(bottom)} x2={r2(pressAft)} y2={r2(bottom)}/>
      </g>

      {/* Frame ribs & station tags */}
      <g
        className={`ab-part ab-ribs ${isOn("ribs") && !hasSingleFrame ? "is-active" : ""} ${hasSingleFrame ? "has-active-frame" : ""}`}
        data-cad-part="ribs"
        {...bindPart("ribs")}
      >
        {ticks.map(({frame, x, tier}) => {
          const singleHit = hasSingleFrame && String(activeFrame) === String(frame.id);
          return (
            <g
              key={frame.id}
              className={`ab-rib-item ${singleHit ? "is-frame-active" : ""}`}
              data-cad-frame={frame.id}
            >
              <line
                className="ab-rib-line"
                x1={r2(x)}
                y1={r2(top + 1)}
                x2={r2(x)}
                y2={r2(bottom - 1)}
                stroke={tier <= 2 ? "var(--wb-blueprint-ink)" : "var(--wb-ink-muted)"}
                strokeOpacity={tier <= 2 ? 0.34 : 0.18}
                strokeWidth={tier <= 2 ? 0.8 : 0.45}
              />
              {singleHit && (
                <>
                  <circle className="ab-frame-dot" cx={r2(x)} cy={r2(bottom)} r="2.4"/>
                  <rect className="ab-frame-tag" x={r2(x - 16)} y={r2(bottom + 9)} width="32" height="11" rx="2.5"/>
                  <text className="ab-frame-tag-text" x={r2(x)} y={r2(bottom + 17)}>{`Fr.${frame.label}`}</text>
                </>
              )}
            </g>
          );
        })}
      </g>

      {/* Double-cavity airtight floor beam */}
      {floorSeg && (
        <g className={`ab-part ${isOn("floor") ? "is-active" : ""}`} data-cad-part="floor" {...bindPart("floor")}>
          <rect
            className="ab-floor-band"
            x={r2(floorSeg.x1 + 1)}
            y={r2(floorTopY)}
            width={r2(Math.max(8, floorSeg.x2 - floorSeg.x1 - 2))}
            height={r2(Math.max(3, floorBottomY - floorTopY))}
          />
          <line className="ab-floor-flange" x1={r2(floorSeg.x1 + 1)} y1={r2(floorTopY)} x2={r2(floorSeg.x2 - 1)} y2={r2(floorTopY)}/>
        </g>
      )}

      {/* Forward & aft pressure bulkhead domes */}
      <g className={`ab-part ${isOn(frontPartId) ? "is-active" : ""}`} data-cad-part={frontPartId} {...bindPart(frontPartId)}>
        <path className="ab-dome-fill" d={frontDome.dome}/>
        <rect x={r2(pressFront - 8)} y={r2(top - 3)} width="14" height={r2(bottom - top + 6)} fill="transparent"/>
      </g>
      <g className={`ab-part ${isOn(aftPartId) ? "is-active" : ""}`} data-cad-part={aftPartId} {...bindPart(aftPartId)}>
        <path className="ab-dome-fill" d={aftDome.dome}/>
        <rect x={r2(pressAft - 4)} y={r2(top - 3)} width="16" height={r2(bottom - top + 6)} fill="transparent"/>
      </g>

      {/* Interactive cockpit windshield */}
      <g className={`ab-part ${isOn("glazing-cockpit") ? "is-active" : ""}`} data-cad-part="glazing-cockpit" {...bindPart("glazing-cockpit")}>
        {windshield.map((pane, idx) => (
          <path key={idx} className="ab-glass-fill" d={pane.d}/>
        ))}
      </g>

      {/* Interactive cabin windows */}
      <g className={`ab-part ${isOn("glazing-cabin") ? "is-active" : ""}`} data-cad-part="glazing-cabin" {...bindPart("glazing-cabin")}>
        {cabinWinGroups.length > 0 ? cabinWinGroups.map(group => (
          <React.Fragment key={group.key}>
            {group.positions.map((cx, i) => (
              <ellipse key={i} className="ab-glass-fill" cx={r2(cx)} cy={r2(group.cy)} rx={r2(group.rx)} ry={r2(group.ry)}/>
            ))}
          </React.Fragment>
        )) : (() => {
          const x1 = cockpitSeg ? cockpitSeg.x2 + 6 : pressFront + 32;
          const x2 = pressAft - 8;
          const n = Math.max(3, Math.min(7, Math.floor((x2 - x1) / 18)));
          if (x2 <= x1 + 6) return null;
          return Array.from({length: n}, (_, i) => (
            <ellipse
              key={i}
              className="ab-glass-fill"
              cx={r2(x1 + ((i + 0.5) * (x2 - x1)) / n)}
              cy={r2(cy - radius * 0.16)}
              rx="1.9"
              ry="2.8"
            />
          ));
        })()}
      </g>

      {/* Minimalist cabin occupant pitch markers (no stick figures) */}
      <g className={`ab-part ${isOn("personnel") ? "is-active" : ""}`} data-cad-part="personnel" {...bindPart("personnel")}>
        {[
          pressFront + (cockpitSeg ? (cockpitSeg.x2 - pressFront) * 0.52 : 18),
          cockpitSeg ? cockpitSeg.x2 + 18 : pressFront + (pressAft - pressFront) * 0.45,
          floorSeg ? (floorSeg.x1 + floorSeg.x2) / 2 : pressFront + (pressAft - pressFront) * 0.68,
        ].map((px, idx) => (
          <g key={idx}>
            <rect x={r2(px - 3)} y={r2(cy - 4)} width="6" height="9" fill="transparent"/>
            <path className="ab-occ-mark" d={`M ${r2(px - 2)} ${r2(cy + 3.5)} V ${r2(cy - 1)} h 3.2 v 4.5`}/>
            <circle className="ab-occ-mark" cx={r2(px - 0.5)} cy={r2(cy - 3.2)} r="1.1"/>
          </g>
        ))}
      </g>

      {/* Aft avionics rack bay */}
      {aftSeg && (
        <g
          className={`ab-part ab-equipment ${isOn("equipment") ? "is-active" : ""} ${equipmentEnabled ? "" : "is-muted"}`}
          data-cad-part="equipment"
          {...bindPart("equipment")}
        >
          <rect
            className="ab-equip-box"
            x={r2(aftSeg.x1 + 4)}
            y={r2(cy - radius * 0.42)}
            width={r2(Math.max(10, aftSeg.x2 - aftSeg.x1 - 8))}
            height={r2(radius * 0.84)}
            rx="1.5"
          />
          <circle className="ab-equip-led" cx={r2(aftSeg.x2 - 8)} cy={r2(cy)} r="1.4"/>
        </g>
      )}

      {/* Subtle hairline solar irradiance vectors */}
      <g className={`ab-part ${isOn("solar") ? "is-active" : ""}`} data-cad-part="solar" {...bindPart("solar")}>
        {[
          pressFront + (cockpitSeg ? (cockpitSeg.x2 - pressFront) * 0.35 : 14),
          pressFront + (pressAft - pressFront) * 0.52,
          pressFront + (pressAft - pressFront) * 0.74,
        ].map((sx, idx) => (
          <g key={idx}>
            <line className="ab-solar-ray" x1={r2(sx - 8)} y1={r2(Math.max(6, top - 16))} x2={r2(sx)} y2={r2(top - 2)}/>
            <line x1={r2(sx - 8)} y1={r2(Math.max(6, top - 16))} x2={r2(sx)} y2={r2(top - 2)} stroke="transparent" strokeWidth="7"/>
            <path className="ab-solar-head" d={`M ${r2(sx - 3.2)} ${r2(top - 4.4)} L ${r2(sx)} ${r2(top - 1.6)} L ${r2(sx + 1.2)} ${r2(top - 5.4)}`}/>
          </g>
        ))}
      </g>
    </g>
  );
}

/** Single unified theme-reactive parametric aerospace CAD side-elevation kernel.
 * Supports catalog (`240×82`), card (`360×112`), and detail (`640×200`) viewports.
 * @param {object} props
 * @returns {React.JSX.Element} */
export function AircraftElevation({
  spec: rawSpec,
  layout: providedLayout,
  variant = "card",
  current,
  activeId = null,
  activeParts = null,
  activeFrame = null,
  onHoverPart,
  onPickPart,
  partEvents,
  interactive,
  className = "",
  children,
}) {
  const uid = useId().replace(/:/g, "");
  const glassGradId = `ab-glass-${uid}`;
  const isInteractive = interactive ?? variant !== "catalog";

  const layout = useMemo(() => {
    if (providedLayout && providedLayout.box && providedLayout.spec) return providedLayout;
    const spec = buildBlueprintSpec(rawSpec, {current});
    return computeElevationLayout(spec, variant);
  }, [rawSpec, providedLayout, variant, current]);

  const {box, airframe, tail, engine, spec} = layout;
  const isLegacyV2 = spec.schema === "v2" && Boolean(partEvents);
  const hasActive = Boolean(activeId || activeParts?.size || (activeFrame != null && activeFrame !== ""));
  const svgClass = [
    "ab-svg",
    variant === "catalog" ? "tc-side-view tno-catalog-svg" : "tc-side-view",
    hasActive ? "has-active" : "",
    className,
  ].filter(Boolean).join(" ");

  return (
    <svg
      className={svgClass}
      viewBox={`0 0 ${box.width} ${box.height}`}
      data-airframe={airframe}
      data-tail={tail}
      data-engine={engine}
      aria-hidden={isInteractive || children ? undefined : true}
      role={isInteractive || children ? "group" : undefined}
      aria-label={isInteractive || children ? "机身纵剖与隔框站位" : undefined}
      fill="none"
      strokeLinejoin="round"
    >
      <defs>
        <linearGradient id={glassGradId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="var(--wb-thermal-cold)" stopOpacity="0.28"/>
          <stop offset="55%" stopColor="var(--wb-thermal-cold)" stopOpacity="0.14"/>
          <stop offset="100%" stopColor="var(--wb-blueprint-accent)" stopOpacity="0.22"/>
        </linearGradient>
      </defs>

      {/* Theme-reactive blueprint backing (grid shown on full-bleed catalog thumbnails) */}
      {variant === "catalog" ? (
        <>
          <pattern id={`${glassGradId}-grid`} width="12" height="12" patternUnits="userSpaceOnUse">
            <path d="M 12 0 L 0 0 0 12" fill="none" stroke="var(--wb-blueprint-grid)" strokeOpacity="0.45" strokeWidth="0.5"/>
          </pattern>
          <rect width={box.width} height={box.height} fill={`url(#${glassGradId}-grid)`}/>
        </>
      ) : (
        <rect width={box.width} height={box.height} fill="var(--wb-blueprint-bg)"/>
      )}

      {/* Detail sheet drafting corner registration marks */}
      {variant === "detail" && <CornerMarks box={box}/>}

      {/* Airframe aerodynamic projections */}
      <AirframeProjection layout={layout}/>

      {/* Fuselage outer mold line, domes, floor beam, glazing & windows */}
      <FuselageStructure layout={layout} glassGradId={glassGradId} interactive={isInteractive && !isLegacyV2 && !children}/>

      {/* 3-tier frame tick ruler & overall L dimension */}
      <StationRuler layout={layout} showAllTickLines={true}/>

      {/* Interactive hit layer (parametric v3/vnext-1 vs legacy v2) */}
      {isInteractive && !children && (
        isLegacyV2 ? (
          <LegacyInteractiveOverlay
            layout={layout}
            activeParts={activeParts}
            activeFrame={activeFrame}
            partEvents={partEvents}
          />
        ) : (
          <ParametricOverlay
            layout={layout}
            current={current}
            activeId={activeId}
            onHoverPart={onHoverPart}
            onPickPart={onPickPart}
          />
        )
      )}

      {/* Optional custom overlay slot for backward-compatible wrapper callers */}
      {children}
    </svg>
  );
}
