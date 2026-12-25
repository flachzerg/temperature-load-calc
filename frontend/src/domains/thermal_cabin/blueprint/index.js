import React from "react";
import {buildBlueprintSpec} from "./spec.js";
import {computeElevationLayout} from "./geometry.js";
import {AircraftElevation} from "./AircraftElevation.jsx";

export {AircraftElevation} from "./AircraftElevation.jsx";
export {buildBlueprintSpec, adaptLegacyHandoff, adaptParametricV3, adaptVNext, adaptCatalogData} from "./spec.js";
export {computeElevationLayout, estimateDiameter, classifyAirframe, computeFrameTicks, assignDeckLanes} from "./geometry.js";

/** Render a compact deep-navy aerospace CAD silhouette for fleet catalog cards.
 * Returns null when the model has no station frames yet.
 * @param {object} preset
 * @param {object} [options]
 * @returns {React.JSX.Element|null} */
export function renderCatalogBlueprint(preset, options = {}) {
  const spec = buildBlueprintSpec(preset);
  if (!spec.frames.length) return null;
  const variant = options.variant ?? "catalog";
  return React.createElement(AircraftElevation, {spec, variant, interactive: false});
}
