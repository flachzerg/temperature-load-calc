/**
 * Unified Bauhaus Workbench vNext Design System entrypoint.
 * Exports all 19 L1 core primitives, 6 L2 engineering controls, five-layer registry metadata,
 * WCAG contrast helpers, and the VS Code-style runtime ThemeEngine + ThemeProvider.
 */

// --- L1 Core Primitives (19) ---
export {Badge, badgeVariants} from "@/components/ui/badge";
export {Button, buttonVariants} from "@/components/ui/button";
export {
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardAction,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
export {Checkbox} from "@/components/ui/checkbox";
export {Collapsible, CollapsibleTrigger, CollapsibleContent} from "@/components/ui/collapsible";
export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
export {HoverCard, HoverCardTrigger, HoverCardContent} from "@/components/ui/hover-card";
export {Input} from "@/components/ui/input";
export {Label} from "@/components/ui/label";
export {Popover, PopoverTrigger, PopoverContent, PopoverAnchor} from "@/components/ui/popover";
export {ScrollArea, ScrollBar} from "@/components/ui/scroll-area";
export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
export {Separator} from "@/components/ui/separator";
export {Switch} from "@/components/ui/switch";
export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
} from "@/components/ui/table";
export {Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants} from "@/components/ui/tabs";
export {Textarea} from "@/components/ui/textarea";
export {ToggleGroup, ToggleGroupItem} from "@/components/ui/toggle-group";
export {Tooltip, TooltipTrigger, TooltipContent, TooltipProvider} from "@/components/ui/tooltip";

// --- L2 Engineering Controls (6) ---
export {AppTooltip} from "@/workbench/ui/AppTooltip";
export {WorkflowSelect} from "@/workflow/Select";
export {SlidingTabContainer, useSlidingIndicator} from "@/workflow/TabsBar";
export {FlatNumeric} from "./components/FlatNumeric.jsx";
export {SegmentedControl} from "./components/SegmentedControl.jsx";
export {ThemeSwitcher} from "./components/ThemeSwitcher.jsx";

// --- Five-Layer Component Registry & Contracts ---
export {
  DESIGN_SYSTEM_VERSION,
  THEME_CONTRACT_VERSION,
  DENSITIES,
  THEME_TYPES,
  COMPONENT_LAYERS,
  LAYER_IDS,
  validateRegistryEntry,
} from "./contracts.js";
export {
  COMPONENT_REGISTRY,
  getComponentMeta,
  listComponentsByLayer,
  listAllComponents,
  getRegistrySummary,
} from "./registry.js";

// --- Runtime ThemeEngine, Provider & WCAG Contrast ---
export {
  DEFAULT_THEME_ID,
  STYLE_ELEMENT_ID,
  STORAGE_KEYS,
  BUILTIN_THEMES,
  BUILTIN_THEME_IDS,
  REQUIRED_COLOR_KEYS,
  REQUIRED_GEOMETRY_KEYS,
  ThemeEngine,
  themeEngine,
  tokenKeyToCssVar,
  isSafeCssColor,
  isSafeGeometryValue,
  validateCustomizations,
  validateThemeManifest,
  buildThemeCss,
  registerTheme,
  applyTheme,
  getActiveTheme,
  subscribe,
  exportThemeJson,
  importThemeJson,
  listThemes,
  setDensity,
  resetTheme,
} from "./themes/engine.js";
export {ThemeProvider, useTheme, useThemeTokens} from "./themes/ThemeProvider.jsx";
export {
  parseColor,
  compositeOver,
  relativeLuminance,
  contrastRatio,
  pickAccessibleInk,
  CONTRAST_PAIRS,
  auditThemeContrast,
} from "./themes/contrast.js";
