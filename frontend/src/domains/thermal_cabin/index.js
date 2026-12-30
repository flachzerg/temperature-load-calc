import {BlueprintSection} from "../../workflow/Blueprint";
import {HeatBreakdown} from "../../workflow/HeatBreakdown";
import {EnvelopeView} from "../../workflow/Envelope";
import {ScenarioWorkbench} from "../../workbench/views/ScenarioWorkbench.jsx";
import {DynamicCabinBlueprint} from "./views/DynamicCabinBlueprint";
import {BlueprintViewport} from "./views/BlueprintViewport.jsx";
import {AircraftDesignDock} from "./design/index.js";
import {ThermalProductionLines, renderThermalCatalogSilhouette} from "./production/ThermalProductionLines";
import {buildThermalBreakdown, buildThermalSpecChips} from "./production/thermalCatalog";
import {PhysicsOptionsBar, TransientView, isBranchOff} from "./views/PhysicsOptionsBar";
import {formatValue, formatWatts} from "../../workflow/values";
import "./thermal-domain.css";

/** Resolve graph selections to editable entities in the model pane.
 * @param {string} type @param {object|string} [part] @returns {string|undefined} */
function editorSection(type, part) {
  return part ? "geometry" : ({
    "parametric.geometry": "geometry", "parametric.glazing_solar": "geometry",
    "parametric.wall": "layer_stack", "parametric.floor_bulkhead": "floor",
  })[type];
}

/** Resolve a handoff port to its parameter group.
 * @param {string} type @param {string} port @returns {string} */
function parameterGroup(type, port) {
  return ({
    "partition.endwall": "bulkheads", "floor.solve": "floor", "geometry.layout": "segments",
    "structure.fin_region": "frames", "structure.skin_band": "wall", "environment.skin_solar": "boundary",
    "glazing.solve": port === "solar_heat" ? "glazing_optical" : "glazing_conduction",
    "loads.equipment": "equipment", "loads.personnel": "personnel", "surface.net_area": "stringer",
  })[type] || "solver";
}

/** Preserve the compact two-zone handoff summary. @param {object} current @returns {object[]} */
function handoffSummary(current) {
  return [
    {key: "total", label: "总计", value: formatWatts(current?.total_w), primary: true},
    {key: "cockpit", label: "驾", value: formatWatts(current?.cockpit_w)},
    {key: "cabin", label: "客", value: formatWatts(current?.cabin_w)},
    {key: "ua", label: "UA", value: formatValue(current?.ua_total_w_k, 2)},
  ];
}

/** Register optional thermal-cabin views without importing the workbench registry. @param {(id:string, plugin:object) => void} registerDomainUI */
export function registerThermalCabinUI(registerDomainUI) {
  registerDomainUI("thermal_cabin", {
    physicsOptions: PhysicsOptionsBar,
    transientView: TransientView,
    isBranchOff, editorSection, parameterGroup, handoffSummary,
    defaultComparison: "solar.effective_area",
    supportsBlueprint: true,
    designTabLabel: "机体设计",
    blueprintViewport: BlueprintViewport,
    designWorkspace: AircraftDesignDock,
    scenarioWorkspace: ScenarioWorkbench,
    overview: DynamicCabinBlueprint,
    nodeDiagram: BlueprintSection,
    contributionView: HeatBreakdown,
    envelopeView: EnvelopeView,
    productionLines: ThermalProductionLines,
    catalogSilhouette: renderThermalCatalogSilhouette,
    catalogBreakdown: buildThermalBreakdown,
    catalogSpecChips: buildThermalSpecChips,
  });
}
