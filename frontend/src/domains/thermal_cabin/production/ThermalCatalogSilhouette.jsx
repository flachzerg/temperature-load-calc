import React, {memo, useMemo} from "react";
import {catalogGeometry} from "./thermalCatalog";
import {adaptCatalogData, AircraftElevation, computeElevationLayout, renderCatalogBlueprint} from "../blueprint";
import {buildCadThumbnail} from "../blueprint/cadEngine.js";

/** Project actual stations into the unified blueprint coordinate frame.
 * Kept as a compatibility adapter for legacy callers.
 * @param {object} data
 * @returns {object} */
export function sideLayout(data) {
  const spec = adaptCatalogData(data);
  const layout = computeElevationLayout(spec, "catalog");
  return {
    ...data,
    ...layout,
    kind: layout.airframe,
    bounds: layout.tier1Ids,
    bulkheads: layout.partitions,
  };
}

/** Thin compatibility wrapper delegating rendering to AircraftElevation.
 * @param {{layout: object, children?: React.ReactNode}} props
 * @returns {React.JSX.Element} */
export function ThermalSideView({layout, children}) {
  return (
    <AircraftElevation layout={layout} variant="catalog" interactive={false}>
      {children}
    </AircraftElevation>
  );
}

/** Ultra-fast (<0.2ms) FleetRail aircraft silhouette powered by clean-room `buildCadThumbnail`.
 * For blank aircraft drafts without frames yet, renders a crisp dashed blueprint aircraft outline
 * instead of falling back to the generic non-aircraft enclosure chassis. */
const CadCardSilhouette = memo(function CadCardSilhouette({project, blank = false}) {
  const thumb = useMemo(() => buildCadThumbnail(project), [project]);
  const dash = blank ? "3.2 2.2" : undefined;
  const inkOpacity = blank ? "0.6" : undefined;
  return (
    <svg
      className="tno-cad-svg"
      viewBox={thumb.viewBox}
      preserveAspectRatio="xMidYMid meet"
      data-blank-draft={blank ? "true" : undefined}
      aria-hidden="true"
    >
      {blank && (
        <line
          x1="8"
          y1="39"
          x2="212"
          y2="39"
          stroke="var(--wb-blueprint-ink)"
          strokeOpacity="0.28"
          strokeWidth="0.7"
          strokeDasharray="8 3 2 3"
        />
      )}
      {thumb.tailPath && (
        <path
          d={thumb.tailPath}
          fill={blank ? "none" : "var(--wb-blueprint-bg)"}
          stroke="var(--wb-blueprint-ink)"
          strokeOpacity={inkOpacity}
          strokeWidth="0.95"
          strokeDasharray={dash}
          strokeLinejoin="round"
        />
      )}
      <path
        d={thumb.hullPath}
        fill={blank ? "none" : "var(--wb-blueprint-bg)"}
        stroke="var(--wb-blueprint-ink)"
        strokeOpacity={inkOpacity}
        strokeWidth="1.1"
        strokeDasharray={dash}
        strokeLinejoin="round"
      />
      {!blank && thumb.nosePath && (
        <path d={thumb.nosePath} fill="var(--wb-bg-muted)" stroke="var(--wb-ink-muted)" strokeWidth="0.65" />
      )}
      {!blank && thumb.highlightPath && (
        <path d={thumb.highlightPath} fill="var(--wb-status-info-bg)" stroke="none" opacity="0.7" />
      )}
      {!blank && thumb.windowPaths.map((d, i) => (
        <path key={i} d={d} fill="var(--wb-status-info-bg)" stroke="var(--wb-blueprint-accent)" strokeWidth="0.65" />
      ))}
      {thumb.wingPath && (
        <path
          d={thumb.wingPath}
          fill={blank ? "none" : "var(--wb-blueprint-bg)"}
          stroke="var(--wb-blueprint-ink)"
          strokeOpacity={inkOpacity}
          strokeWidth="0.9"
          strokeDasharray={dash}
          strokeLinejoin="round"
        />
      )}
      {thumb.nacellePath && (
        <path
          d={thumb.nacellePath}
          fill={blank ? "none" : "var(--wb-blueprint-bg)"}
          stroke="var(--wb-blueprint-ink)"
          strokeOpacity={inkOpacity}
          strokeWidth="0.9"
          strokeDasharray={dash}
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
});

/** Render a fleet catalog card silhouette using the clean-room parametric CAD thumbnail engine.
 * Blank thermal-cabin drafts render a dashed aircraft blueprint outline instead of returning null
 * (which would otherwise fall back to the generic enclosure box silhouette).
 * @param {object} preset
 * @returns {React.JSX.Element|null} */
export function renderThermalCatalogSilhouette(preset) {
  const project = preset?.project ?? preset?.default_project ?? preset;
  if (project?.model?.model_version === "vnext-1") {
    const hasFrames = Boolean(project?.model?.frame_stations?.length);
    return <CadCardSilhouette project={project} blank={!hasFrames} />;
  }
  const data = catalogGeometry(preset);
  if (!data.frames.length) {
    return <CadCardSilhouette project={project} blank={true} />;
  }
  return renderCatalogBlueprint(preset, {variant: "catalog"});
}
