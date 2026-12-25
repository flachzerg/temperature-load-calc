import {BlueprintSection} from "../../workflow/Blueprint";
import {HeatBreakdown} from "../../workflow/HeatBreakdown";
import {EnvelopeView} from "../../workflow/Envelope";
import {DynamicCabinBlueprint} from "./views/DynamicCabinBlueprint";
import {GeometryEditor} from "./geometry/GeometryEditor";
import {StackEditor} from "./layers/StackEditor";
import {FloorEditor} from "./layers/FloorEditor";
import {ThermalProductionLines, renderThermalCatalogSilhouette} from "./production/ThermalProductionLines";
import {buildThermalBreakdown} from "./production/thermalCatalog";
import "./thermal-domain.css";

/** Register optional thermal-cabin views without importing the workbench registry. @param {(id:string, plugin:object) => void} registerDomainUI */
export function registerThermalCabinUI(registerDomainUI) {
  registerDomainUI("thermal_cabin", {
    overview: DynamicCabinBlueprint,
    nodeDiagram: BlueprintSection,
    contributionView: HeatBreakdown,
    envelopeView: EnvelopeView,
    productionLines: ThermalProductionLines,
    catalogSilhouette: renderThermalCatalogSilhouette,
    catalogBreakdown: buildThermalBreakdown,
    entityEditors: {geometry: GeometryEditor, layer_stack: StackEditor, floor: FloorEditor},
  });
}
