import React, {useId} from "react";

/**
 * Cohesive Swiss Bauhaus technical line icon vocabulary for thermal-cabin engineering tables,
 * structural sub-tabs, and parameter semantics (1.45px strokes, currentColor, zero raw hex).
 */

const BASE = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.45,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
};

/** 整机总览与分舱 — side-profile fuselage silhouette with clear internal cabin bulkhead dividers. */
export function IconAxisSkeleton({size = 14, className = ""}) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} {...BASE}>
      <path d="M1.6 10.2C1.6 7.8 3.2 6.4 5.4 6.4H11.2L13.4 3.4H14.5L13.6 7.5L14.4 8.5V10.1C14.4 10.9 13.7 11.4 12.6 11.4H3C2.1 11.4 1.6 10.9 1.6 10.2Z" />
      <path d="M5.6 6.6V11.2M9.4 6.6V11.2" />
    </svg>
  );
}

/** 隔框与长桁 — fuselage structural cross-section frame ring with radial stringer stiffeners and deck chord. */
export function IconFrameRib({size = 14, className = ""}) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} {...BASE}>
      <path d="M8 2A6 6 0 1 1 7.99 2Z" />
      <path d="M8 4.2A3.8 3.8 0 1 1 7.99 4.2Z" strokeOpacity="0.65" />
      <path d="M8 2V4.2M8 11.8V14M2 8H4.2M11.8 8H14" />
      <path d="M3.2 10.2H12.8" />
    </svg>
  );
}

/** Clamp a normalized axial coordinate strictly into [0, 1]. */
function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

const PLANFORM_FUSELAGE_D =
  "M12 2.2 C13.25 3.6 13.9 5.6 13.9 7.8 L13.9 15.8 C13.9 18.0 13.1 20.1 12 21.8 C10.9 20.1 10.1 18.0 10.1 15.8 L10.1 7.8 C10.1 5.6 10.75 3.6 12 2.2 Z";

/**
 * Dynamic vertical top-down airplane planform icon (nose pointing UP) with a highlighted
 * axial fuselage band spanning [u0, u1] in [0, 1]. Supports arbitrary built-in and custom segments.
 *
 * @param {{u0?: number, u1?: number, size?: number, active?: boolean, className?: string}} props
 * @returns {React.JSX.Element}
 */
export function IconCompartmentPlanform({
  u0 = 0,
  u1 = 1,
  size = 20,
  active = false,
  className = "",
}) {
  const clipId = useId();
  const c0 = clamp01(u0);
  const c1 = clamp01(u1);
  const start = Math.min(c0, c1);
  const end = Math.max(c0, c1);

  const yStart = 3.2 + start * 16.0;
  const yEnd = 3.2 + end * 16.0;
  const rawHeight = yEnd - yStart;
  let bandY = yStart;
  let bandHeight = rawHeight;
  if (bandHeight < 2.4) {
    const mid = (yStart + yEnd) / 2;
    bandHeight = 2.4;
    bandY = Math.max(3.2, Math.min(19.2 - bandHeight, mid - bandHeight / 2));
  }

  const cls = ["ad-planform-svg", active ? "is-active" : "", className].filter(Boolean).join(" ");

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={cls}
      data-u0={start.toFixed(3)}
      data-u1={end.toFixed(3)}
      aria-hidden="true"
    >
      <defs>
        <clipPath id={clipId}>
          <path d={PLANFORM_FUSELAGE_D} />
        </clipPath>
      </defs>
      {/* Symmetric swept wings & horizontal tailplane */}
      <path
        className="ad-planform-wings"
        d="M10.1 9.6L2.6 13.3v1.8l7.5-2.1M13.9 9.6l7.5 3.7v1.8l-7.5-2.1M10.5 18.0l-3.7 2.1v1.1l4.3-1.1M13.5 18.0l3.7 2.1v1.1l-4.3-1.1"
      />
      {/* Fuselage body base */}
      <path className="ad-planform-body" d={PLANFORM_FUSELAGE_D} />
      {/* Clipped axial compartment highlight band */}
      <g clipPath={`url(#${clipId})`}>
        <rect
          x="8.5"
          y={Number(bandY.toFixed(2))}
          width="7"
          height={Number(bandHeight.toFixed(2))}
          className="ad-planform-band"
        />
      </g>
      {/* Crisp outer fuselage contour */}
      <path className="ad-planform-outline" d={PLANFORM_FUSELAGE_D} />
    </svg>
  );
}

/** 壁板与材料 — 3-layer wall sandwich cross-section (skin plate, fibrous insulation core, inner liner). */
export function IconWallStack({size = 14, className = ""}) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} {...BASE}>
      <path d="M2.6 2.5V13.5M5.1 2.5V13.5M10.9 2.5V13.5M13.4 2.5V13.5" />
      <path d="M6.4 3.4C9.5 4.4 9.5 5.8 6.4 6.8C9.5 7.8 9.5 9.2 6.4 10.2C9.5 11.2 9.5 12.2 6.4 12.8" />
    </svg>
  );
}

/** 地板与舷窗 / 气密地板 — airplane cabin window above a structural deck slab. */
export function IconFloorGlazing({size = 14, className = ""}) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} {...BASE}>
      <rect x="4.5" y="2.4" width="7" height="7.4" rx="2.8" />
      <path d="M6.4 5.4L8.6 3.8M7.6 7.4L9.6 5.8" strokeOpacity="0.6" />
      <path d="M2 12.6H14" />
    </svg>
  );
}

/** 框距 / 隔框站位 — horizontal caliper span between datum ticks. */
export function IconSpanCaliper({size = 13, className = ""}) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} {...BASE}>
      <path d="M2.2 4v8M13.8 4v8" />
      <path d="M4.5 8h7" />
      <path d="M6 6.5L4.5 8 6 9.5M10 6.5L11.5 8 10 9.5" />
    </svg>
  );
}

/** 站位 — horizontal graduated station datum ruler with origin marker. */
export function IconStationRuler({size = 13, className = ""}) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} {...BASE}>
      <path d="M2 11.5H14" />
      <path d="M2.5 8.5V11.5M5.25 9.8V11.5M8 8V11.5M10.75 9.8V11.5M13.5 8.5V11.5" />
      <path d="M8 6.4L6.3 4H9.7Z" />
    </svg>
  );
}

/** 所属舱段 — compartmentalized cabin zone box. */
export function IconCabinZone({size = 13, className = ""}) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} {...BASE}>
      <rect x="2.2" y="3.5" width="11.6" height="9" rx="1.5" />
      <path d="M6.5 3.5v9M2.2 8h11.6" />
    </svg>
  );
}

/** 框高 — vertical I-beam height arrow between flanges. */
export function IconBeamHeight({size = 13, className = ""}) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} {...BASE}>
      <path d="M4.5 2.5h7M4.5 13.5h7" />
      <path d="M8 4.4v7.2" />
      <path d="M6.4 6L8 4.4 9.6 6M6.4 10L8 11.6 9.6 10" />
    </svg>
  );
}

/** 框厚 — opposed wall thickness arrows across a vertical rib plate. */
export function IconPlateThickness({size = 13, className = ""}) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} {...BASE}>
      <path d="M6.5 3v10M9.5 3v10" />
      <path d="M2 8h3M11 8h3" />
      <path d="M3.8 6.6L5.2 8 3.8 9.4M12.2 6.6L10.8 8l1.4 1.4" />
    </svg>
  );
}

/** 导热周长 — closed fuselage cross-section perimeter ring with directional wrap arrow. */
export function IconPerimeterArc({size = 13, className = ""}) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} {...BASE}>
      <path d="M12.6 5.6A5.2 5.2 0 1 1 10.6 3.5" />
      <path d="M9.6 2.2L11.4 3.6L9.8 5.2" />
    </svg>
  );
}

/** 绝热棉层 / 绝热厚度 — fibrous insulation wave between inner and outer skins. */
export function IconInsulationWave({size = 13, className = ""}) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} {...BASE}>
      <path d="M3 2.5v11M13 2.5v11" />
      <path d="M6 3.5c1.6.9 1.6 2.1 0 3s-1.6 2.1 0 3 1.6 2.1 0 3" />
      <path d="M10 3.5c-1.6.9-1.6 2.1 0 3s1.6 2.1 0 3-1.6 2.1 0 3" />
    </svg>
  );
}

/** 导热系数 — clean geometric lambda thermal conductivity glyph. */
export function IconConductivityLambda({size = 13, className = ""}) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} {...BASE}>
      <path d="M4.4 3H6.1L11.6 13" />
      <path d="M7.8 7.5L4.4 13" />
    </svg>
  );
}

/** 太阳透射 — parallel solar rays passing through a vertical glazing pane. */
export function IconSolarTrans({size = 13, className = ""}) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} {...BASE}>
      <path d="M9.8 2.4V13.6M12.2 2.4V13.6" />
      <path d="M2.2 5L7.6 7.4M6 5.4L7.8 7.5L5.2 8" />
      <path d="M2.2 9.4L7.6 11.8M6 9.8L7.8 11.9L5.2 12.4" />
    </svg>
  );
}

/** 设定舱温 — minimal precision cabin thermometer. */
export function IconCabinTemp({size = 13, className = ""}) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} {...BASE}>
      <path d="M8 2.5v7.2" />
      <path d="M6.4 3.6a1.6 1.6 0 0 1 3.2 0v5.1a2.7 2.7 0 1 1-3.2 0V3.6z" />
      <circle cx="8" cy="11.2" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** 马赫工况 — aerodynamic high-speed airflow stream. */
export function IconMachWind({size = 13, className = ""}) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} {...BASE}>
      <path d="M2 5.5h8.2a1.6 1.6 0 1 0-1.6-1.6" />
      <path d="M2 8.5h11a1.5 1.5 0 1 1-1.5 1.5" />
      <path d="M2 11.5h6.2" />
    </svg>
  );
}

/** 语义标注 / 材料属性 — precision engineering tag. */
export function IconTagNote({size = 13, className = ""}) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} {...BASE}>
      <path d="M2.8 8.3V3.5h4.8l5.6 5.6-4.8 4.8-5.6-5.6z" />
      <circle cx="5.8" cy="6.2" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** 面积 / 几何投影 — hatched engineering area square. */
export function IconAreaSquare({size = 13, className = ""}) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} {...BASE}>
      <rect x="2.8" y="2.8" width="10.4" height="10.4" rx="1" />
      <path d="M2.8 8l5.2-5.2M5.2 13.2l8-8" />
    </svg>
  );
}

/**
 * Compact header helper combining a bespoke technical line icon, Chinese label,
 * and a refined muted condensed unit pill (matching the Swiss Bauhaus prototype).
 * @param {{icon?: React.ComponentType<{size?: number, className?: string}>, label: string, unit?: string}} props
 */
export function ParamColHeader({icon: Icon, label, unit = ""}) {
  return (
    <span className="ad-th-inner">
      {Icon && <Icon size={13} className="ad-th-icon" />}
      <span className="ad-th-label">{label}</span>
      {unit && <span className="wb-th-unit">{unit}</span>}
    </span>
  );
}

/** Compact 8-icon engineering vocabulary legend shown at the bottom of structural tables. */
export const PARAMETER_ICON_LEGEND = Object.freeze([
  {id: "station", label: "隔框站位", Icon: IconSpanCaliper},
  {id: "wall", label: "壁面分层", Icon: IconWallStack},
  {id: "insul", label: "绝热棉层", Icon: IconInsulationWave},
  {id: "lambda", label: "导热系数", Icon: IconConductivityLambda},
  {id: "solar", label: "太阳透射", Icon: IconSolarTrans},
  {id: "floor", label: "气密地板", Icon: IconFloorGlazing},
  {id: "temp", label: "设定舱温", Icon: IconCabinTemp},
  {id: "mach", label: "马赫工况", Icon: IconMachWind},
]);
