/**
 * Public barrel for the Bauhaus Workbench placeholder Agent sidebar and Tool Bus.
 */

export {AgentDock} from "./AgentDock.jsx";
export {AgentComposer} from "./AgentComposer.jsx";
export {ChangePlanCard} from "./ChangePlanCard.jsx";
export {OFFLINE_PRESETS, planOfflinePrompt} from "./offlinePlanner.js";
export {
  FIELD_LABELS,
  WORKBENCH_TOOL_SCHEMAS,
  createWorkbenchToolBus,
  deriveOperatingPoint,
  dryRunToolCalls,
  executeAgentPlanApply,
  formatFieldLabel,
  insertFramesShiftRenumber,
  isVNextEditableProject,
  patchProjectFields,
  recomputeSegmentStringers,
} from "./toolBus.js";
