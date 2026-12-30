/**
 * Barrel export for the Wave 2 Structural Aircraft Design Workbench (`AircraftDesignDock`).
 */

export {
  AircraftDesignDock,
  DESIGN_TABS,
  computeSegmentPlanformBounds,
  normalizeFocusPath,
  resolvePanelForPath,
} from "./AircraftDesignDock.jsx";
export {
  AdvancedDisclosure,
  BodySkeletonPanel,
  ExteriorEnvelopeSection,
  buildZoneGroupOptions,
  formatZoneGroupLabel,
  getDomainTerms,
} from "./BodySkeletonPanel.jsx";
export {SegmentAssemblyPanel, estimateWallUValue} from "./SegmentAssemblyPanel.jsx";
export {FramesStringersPanel} from "./FramesStringersPanel.jsx";
export {InsertFramesPopover} from "./InsertFramesPopover.jsx";
export {WallPropertiesPanel} from "./WallPropertiesPanel.jsx";
export {
  FloorGlazingLoadsPanel,
  FLOOR_TEMPLATES,
  applyFloorTemplate,
  normalizeNormalVector,
} from "./FloorGlazingLoadsPanel.jsx";
export {
  useVirtualRows,
  computeVirtualWindow,
  DEFAULT_VIRTUAL_THRESHOLD,
  DEFAULT_ROW_HEIGHT,
} from "./useVirtualRows.js";
export {
  indexVNextParameters,
  searchVNextParameters,
  suggestVariantName,
  summarizeDesignChanges,
} from "./designIndex.js";
export {
  FuselagePartitionSlider,
  buildPartitionSliderModel,
  applyPartitionStopMove,
  scaleFramesToTargetLength,
} from "./FuselagePartitionSlider.jsx";
export {
  IconCompartmentPlanform,
  IconFrameRib,
} from "./ThermalIcons.jsx";
