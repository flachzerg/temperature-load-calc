import React from "react";
import {catalogGeometry} from "./thermalCatalog";
import {adaptCatalogData, AircraftElevation, computeElevationLayout, renderCatalogBlueprint} from "../blueprint";

/** Project actual stations into the unified deep-navy blueprint coordinate frame.
 * Kept as a compatibility adapter for callers such as EditorPreviewPane.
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

/** Thin compatibility wrapper delegating all rendering to the unified AircraftElevation kernel.
 * @param {{layout: object, children?: React.ReactNode}} props
 * @returns {React.JSX.Element} */
export function ThermalSideView({layout, children}) {
  return (
    <AircraftElevation layout={layout} variant="catalog" interactive={false}>
      {children}
    </AircraftElevation>
  );
}

/** Render a fleet catalog card silhouette using the unified parametric aerospace CAD engine.
 * Returns null when the model has no station frames yet.
 * @param {object} preset
 * @returns {React.JSX.Element|null} */
export function renderThermalCatalogSilhouette(preset) {
  const data = catalogGeometry(preset);
  if (!data.frames.length) return null;
  return renderCatalogBlueprint(preset, {variant: "catalog"});
}
