/**
 * Five-layer unified component metadata registry for Bauhaus Workbench vNext.
 * Records structured metadata (id, layer, source, exports, slots, variants, sizes) for all L1-L5 components.
 * Zero React/CSS imports so Node static gates can validate registry integrity directly.
 */

import {COMPONENT_LAYERS, LAYER_IDS} from "./contracts.js";

/** @type {ReadonlyArray<{id: string, layer: string, source: string, exports: string[], slots: string[], variants: string[], sizes: string[]}>} */
export const COMPONENT_REGISTRY = Object.freeze([
  // --- L1 Core Primitives (19) ---
  {
    id: "badge",
    layer: "L1",
    source: "frontend/src/components/ui/badge.tsx",
    exports: ["Badge", "badgeVariants"],
    slots: ["badge"],
    variants: ["default", "secondary", "destructive", "outline", "ghost", "link"],
    sizes: ["sm", "default"],
  },
  {
    id: "button",
    layer: "L1",
    source: "frontend/src/components/ui/button.tsx",
    exports: ["Button", "buttonVariants"],
    slots: ["button"],
    variants: ["default", "destructive", "outline", "secondary", "ghost", "link"],
    sizes: ["default", "xs", "sm", "lg", "icon", "icon-xs", "icon-sm", "icon-lg"],
  },
  {
    id: "card",
    layer: "L1",
    source: "frontend/src/components/ui/card.tsx",
    exports: ["Card", "CardHeader", "CardFooter", "CardTitle", "CardAction", "CardDescription", "CardContent"],
    slots: ["card", "card-header", "card-title", "card-description", "card-action", "card-content", "card-footer"],
    variants: ["default"],
    sizes: ["default"],
  },
  {
    id: "checkbox",
    layer: "L1",
    source: "frontend/src/components/ui/checkbox.tsx",
    exports: ["Checkbox"],
    slots: ["checkbox", "checkbox-indicator"],
    variants: ["default"],
    sizes: ["default"],
  },
  {
    id: "collapsible",
    layer: "L1",
    source: "frontend/src/components/ui/collapsible.tsx",
    exports: ["Collapsible", "CollapsibleTrigger", "CollapsibleContent"],
    slots: ["collapsible", "collapsible-trigger", "collapsible-content"],
    variants: ["default"],
    sizes: ["default"],
  },
  {
    id: "dialog",
    layer: "L1",
    source: "frontend/src/components/ui/dialog.tsx",
    exports: [
      "Dialog",
      "DialogClose",
      "DialogContent",
      "DialogDescription",
      "DialogFooter",
      "DialogHeader",
      "DialogOverlay",
      "DialogPortal",
      "DialogTitle",
      "DialogTrigger",
    ],
    slots: [
      "dialog",
      "dialog-trigger",
      "dialog-portal",
      "dialog-close",
      "dialog-overlay",
      "dialog-content",
      "dialog-header",
      "dialog-footer",
      "dialog-title",
      "dialog-description",
    ],
    variants: ["default"],
    sizes: ["default"],
  },
  {
    id: "hover-card",
    layer: "L1",
    source: "frontend/src/components/ui/hover-card.tsx",
    exports: ["HoverCard", "HoverCardTrigger", "HoverCardContent"],
    slots: ["hover-card", "hover-card-trigger", "hover-card-content"],
    variants: ["default"],
    sizes: ["default"],
  },
  {
    id: "input",
    layer: "L1",
    source: "frontend/src/components/ui/input.tsx",
    exports: ["Input"],
    slots: ["input"],
    variants: ["default"],
    sizes: ["xs", "sm", "default"],
  },
  {
    id: "label",
    layer: "L1",
    source: "frontend/src/components/ui/label.tsx",
    exports: ["Label"],
    slots: ["label"],
    variants: ["default"],
    sizes: ["default"],
  },
  {
    id: "popover",
    layer: "L1",
    source: "frontend/src/components/ui/popover.tsx",
    exports: ["Popover", "PopoverTrigger", "PopoverContent", "PopoverAnchor"],
    slots: ["popover", "popover-trigger", "popover-anchor", "popover-content"],
    variants: ["default"],
    sizes: ["default"],
  },
  {
    id: "scroll-area",
    layer: "L1",
    source: "frontend/src/components/ui/scroll-area.tsx",
    exports: ["ScrollArea", "ScrollBar"],
    slots: ["scroll-area", "scroll-area-viewport", "scroll-area-scrollbar", "scroll-area-thumb"],
    variants: ["default"],
    sizes: ["default"],
  },
  {
    id: "select",
    layer: "L1",
    source: "frontend/src/components/ui/select.tsx",
    exports: [
      "Select",
      "SelectContent",
      "SelectGroup",
      "SelectItem",
      "SelectLabel",
      "SelectScrollDownButton",
      "SelectScrollUpButton",
      "SelectSeparator",
      "SelectTrigger",
      "SelectValue",
    ],
    slots: [
      "select",
      "select-group",
      "select-value",
      "select-trigger",
      "select-content",
      "select-label",
      "select-item",
      "select-item-indicator",
      "select-separator",
      "select-scroll-up-button",
      "select-scroll-down-button",
    ],
    variants: ["default"],
    sizes: ["sm", "default"],
  },
  {
    id: "separator",
    layer: "L1",
    source: "frontend/src/components/ui/separator.tsx",
    exports: ["Separator"],
    slots: ["separator"],
    variants: ["horizontal", "vertical"],
    sizes: ["default"],
  },
  {
    id: "switch",
    layer: "L1",
    source: "frontend/src/components/ui/switch.tsx",
    exports: ["Switch"],
    slots: ["switch", "switch-thumb"],
    variants: ["default"],
    sizes: ["sm", "default"],
  },
  {
    id: "table",
    layer: "L1",
    source: "frontend/src/components/ui/table.tsx",
    exports: ["Table", "TableHeader", "TableBody", "TableFooter", "TableHead", "TableRow", "TableCell", "TableCaption"],
    slots: ["table-container", "table", "table-header", "table-body", "table-footer", "table-row", "table-head", "table-cell", "table-caption"],
    variants: ["default"],
    sizes: ["default"],
  },
  {
    id: "tabs",
    layer: "L1",
    source: "frontend/src/components/ui/tabs.tsx",
    exports: ["Tabs", "TabsList", "TabsTrigger", "TabsContent", "tabsListVariants"],
    slots: ["tabs", "tabs-list", "tabs-trigger", "tabs-content"],
    variants: ["default", "line"],
    sizes: ["default"],
  },
  {
    id: "textarea",
    layer: "L1",
    source: "frontend/src/components/ui/textarea.tsx",
    exports: ["Textarea"],
    slots: ["textarea"],
    variants: ["default", "composer"],
    sizes: ["sm", "default"],
  },
  {
    id: "toggle-group",
    layer: "L1",
    source: "frontend/src/components/ui/toggle-group.tsx",
    exports: ["ToggleGroup", "ToggleGroupItem"],
    slots: ["toggle-group", "toggle-group-item"],
    variants: ["default", "outline"],
    sizes: ["xs", "sm", "default"],
  },
  {
    id: "tooltip",
    layer: "L1",
    source: "frontend/src/components/ui/tooltip.tsx",
    exports: ["Tooltip", "TooltipTrigger", "TooltipContent", "TooltipProvider"],
    slots: ["tooltip-provider", "tooltip", "tooltip-trigger", "tooltip-content"],
    variants: ["default"],
    sizes: ["default"],
  },

  // --- L2 Engineering Controls (6) ---
  {
    id: "app-tooltip",
    layer: "L2",
    source: "frontend/src/workbench/ui/AppTooltip.jsx",
    exports: ["AppTooltip"],
    slots: ["tooltip-trigger", "tooltip-content"],
    variants: ["default"],
    sizes: ["default"],
  },
  {
    id: "workflow-select",
    layer: "L2",
    source: "frontend/src/workflow/Select.jsx",
    exports: ["WorkflowSelect"],
    slots: ["select", "select-trigger", "select-content", "select-item"],
    variants: ["default"],
    sizes: ["sm", "default"],
  },
  {
    id: "sliding-tab-container",
    layer: "L2",
    source: "frontend/src/workflow/TabsBar.jsx",
    exports: ["SlidingTabContainer", "useSlidingIndicator"],
    slots: ["sliding-tabs", "sliding-indicator"],
    variants: ["underline", "pill", "solid-pill"],
    sizes: ["default"],
  },
  {
    id: "flat-numeric",
    layer: "L2",
    source: "frontend/src/design-system/components/FlatNumeric.jsx",
    exports: ["FlatNumeric"],
    slots: ["flat-numeric", "flat-numeric-unit"],
    variants: ["default"],
    sizes: ["xs", "sm", "default"],
  },
  {
    id: "segmented-control",
    layer: "L2",
    source: "frontend/src/design-system/components/SegmentedControl.jsx",
    exports: ["SegmentedControl"],
    slots: ["segmented-control", "segmented-control-item"],
    variants: ["flat", "underline"],
    sizes: ["xs", "sm", "default"],
  },
  {
    id: "theme-switcher",
    layer: "L2",
    source: "frontend/src/design-system/components/ThemeSwitcher.jsx",
    exports: ["ThemeSwitcher"],
    slots: ["theme-switcher-trigger", "theme-switcher-popover"],
    variants: ["default", "compact"],
    sizes: ["sm", "default"],
  },

  // --- L3 Layout Containers (2) ---
  {
    id: "resizable-workbench-pane",
    layer: "L3",
    source: "frontend/src/workbench/layout/ResizableWorkbenchPane.jsx",
    exports: ["ResizableWorkbenchPane"],
    slots: ["workbench-pane", "workbench-pane-resize"],
    variants: ["left", "right"],
    sizes: ["default"],
  },
  {
    id: "horizontal-splitter",
    layer: "L3",
    source: "frontend/src/workbench/layout/HorizontalSplitter.jsx",
    exports: ["HorizontalSplitter"],
    slots: ["horizontal-splitter"],
    variants: ["balanced", "top-max", "top-collapsed"],
    sizes: ["default"],
  },

  // --- L4 Data Grids & Diagnostics (5) ---
  {
    id: "blueprint-viewport",
    layer: "L4",
    source: "frontend/src/domains/thermal_cabin/views/BlueprintViewport.jsx",
    exports: ["BlueprintViewport"],
    slots: ["blueprint-viewport", "blueprint-toolbar", "blueprint-layers-popover"],
    variants: ["side", "section", "iso", "blender"],
    sizes: ["default"],
  },
  {
    id: "aircraft-design-dock",
    layer: "L4",
    source: "frontend/src/domains/thermal_cabin/design/AircraftDesignDock.jsx",
    exports: ["AircraftDesignDock", "DESIGN_TABS", "resolvePanelForPath", "normalizeFocusPath"],
    slots: ["aircraft-design-dock", "design-diagnostics-badge"],
    variants: ["skeleton", "frames", "wall", "floor_glazing"],
    sizes: ["default", "wide"],
  },
  {
    id: "scenario-workbench",
    layer: "L4",
    source: "frontend/src/workbench/views/ScenarioWorkbench.jsx",
    exports: ["ScenarioWorkbench"],
    slots: ["scenario-workbench", "scenario-toolbar", "scenario-table"],
    variants: ["default", "wide"],
    sizes: ["default", "wide"],
  },
  {
    id: "envelope-3d",
    layer: "L4",
    source: "frontend/src/workflow/Envelope3D.jsx",
    exports: ["Envelope3D"],
    slots: ["envelope-3d", "envelope-zero-plane"],
    variants: ["3d", "xz", "yz", "xy"],
    sizes: ["default"],
  },
  {
    id: "formula",
    layer: "L4",
    source: "frontend/src/workflow/Formula.jsx",
    exports: ["Formula", "InputGroups", "TraceDetail", "displayText"],
    slots: ["formula", "input-groups", "trace-detail"],
    variants: ["default"],
    sizes: ["default"],
  },

  // --- L5 Agent & AI Primitives (3) ---
  {
    id: "agent-dock",
    layer: "L5",
    source: "frontend/src/workbench/agent/AgentDock.jsx",
    exports: ["AgentDock"],
    slots: ["agent-dock", "agent-microbar", "agent-stream", "agent-empty", "agent-presets"],
    variants: ["offline", "byok"],
    sizes: ["default"],
  },
  {
    id: "change-plan-card",
    layer: "L5",
    source: "frontend/src/workbench/agent/ChangePlanCard.jsx",
    exports: ["ChangePlanCard"],
    slots: ["change-plan-card", "change-plan-gate", "change-plan-entities", "change-plan-patches", "change-plan-warnings", "change-plan-actions"],
    variants: ["pass", "soft_warn", "hard_fail"],
    sizes: ["default"],
  },
  {
    id: "agent-composer",
    layer: "L5",
    source: "frontend/src/workbench/agent/AgentComposer.jsx",
    exports: ["AgentComposer"],
    slots: ["agent-composer-wrap", "agent-composer", "agent-mode-trigger", "agent-byok-popover"],
    variants: ["offline", "byok"],
    sizes: ["default"],
  },
]);

const REGISTRY_BY_ID = new Map(COMPONENT_REGISTRY.map((entry) => [entry.id, entry]));

/**
 * Look up structured metadata for a registered component by ID.
 * @param {string} id Component identifier (e.g. "button", "theme-switcher").
 * @returns {object | null}
 */
export function getComponentMeta(id) {
  return REGISTRY_BY_ID.get(id) ?? null;
}

/**
 * Return all registered components belonging to a specific design-system layer (L1..L5).
 * @param {"L1" | "L2" | "L3" | "L4" | "L5"} layer Layer identifier.
 * @returns {Array<object>}
 */
export function listComponentsByLayer(layer) {
  return COMPONENT_REGISTRY.filter((entry) => entry.layer === layer);
}

/**
 * Return a copy of all registered component descriptors.
 * @returns {Array<object>}
 */
export function listAllComponents() {
  return [...COMPONENT_REGISTRY];
}

/**
 * Summarize registered counts across all five architectural layers.
 * @returns {{total: number, byLayer: Record<string, number>, layers: object}}
 */
export function getRegistrySummary() {
  const byLayer = Object.fromEntries(LAYER_IDS.map((layer) => [layer, 0]));
  for (const entry of COMPONENT_REGISTRY) {
    byLayer[entry.layer] = (byLayer[entry.layer] ?? 0) + 1;
  }
  return {
    total: COMPONENT_REGISTRY.length,
    byLayer,
    layers: COMPONENT_LAYERS,
  };
}
