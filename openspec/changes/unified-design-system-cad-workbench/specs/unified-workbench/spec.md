# Spec: Unified Design System, Headerless Workbench, Parametric Blueprint & 5-Step Aircraft Editor

## Requirement: Unified Design System & Tab Indicator Integrity
- The application MUST define a single root design token namespace (`--ds-*`) covering typography, color surfaces, border/radius/shadow scales, control height ladder (`24px`, `28px`, `32px`, `40px`), and overlay z-index tiers (`2700 < 2800 < 2900 < 3100`).
- Every `SlidingTabContainer` with `variant="underline"` SHALL render `.wf-sliding-indicator` above hovered tab backgrounds (`z-index: 2`) and strip opaque bottom-rounded hover fills so the active underline is never clipped on hover.

## Requirement: Three-Tier Unified Overlay & Tooltip System
- The application SHALL mount exactly one `<TooltipProvider>` at the root.
- Short informational tooltips SHALL use the shared `AppTooltip` component with consistent tokens, collision padding, disabled-element reachability, and zero concurrent native `title` double-popups on toolbar or card actions.
- Rich hover cards (`HoverCard`) and interactive click overlays (`Popover`) SHALL share cohesive light-engineering styling tokens.

## Requirement: Headerless Full-Viewport Workbench & Symmetrical Resizable Panes
- `.workflow-workbench` SHALL NOT render a global 44px `.project-header` or `header-case-pill`; all essential controls (`计算流程 / 包线分析`, `工程模式 / 编排模式`, status/pending-changes, save, export) SHALL live in non-overlapping canvas HUD pills (Studio) and the envelope control bar (Envelope).
- Both Left Rail and Right Dock SHALL share the same resizable pane architecture (`ResizableWorkbenchPane` + `usePaneResize`), supporting pointer drag resizing, double-click width reset, `localStorage` persistence, `36px` collapsed rail parity, and `>= 512px` center canvas protection.
- Left Rail Page 1 title MUST read「机型」（without「生产线」）, and Page 1 cards MUST omit spec chips (moving all specs into the HoverCard).
- Left Rail Page 2 MUST NOT render a full-width scenario-set dropdown under the aircraft title; scenario package switching SHALL use a compact icon Popover when multiple packages exist plus Envelope management.
- All aircraft models (v2, v3, vNext) MUST share one `UnifiedCaseList` component with consistent search, scope filtering, extrema bookmarks, grouping, sorting, and non-overflowing rows.

## Requirement: Modular 3-Stage 7-Module Canvas & Smooth Orthogonal Routing
- Both v2 and v3/vNext thermal cabin workflows SHALL project onto the unified 3-stage 7-module dual-root DAG:
  - Stage 1: `01 飞机本体与几何闭合` and `02 环境工况与边界推导` (parallel independent roots);
  - Stage 2: `03 围护壁面与框桁`, `04 气密地板与隔板`, `05 透明面与太阳辐射`, `06 舱内人员与设备`;
  - Stage 3: `07 分舱热平衡与 UA`.
- All dataflow edges in both Engineering Mode and Orchestration Mode SHALL use unified rounded orthogonal obstacle-avoiding routing (`radius = 10px`) with zero mixed Bezier/orthogonal curves.
- The primary run button (`开始计算`) SHALL remain horizontally centered at the bottom of the canvas in all states, and the bottom-left HUD toolbar SHALL render as a single compact row without orphan wrapped items.

## Requirement: Deep-Navy Parametric Aerospace CAD Blueprint
- Aircraft blueprints across Page 1 cards, Page 2 canvas floating overlay, and the Aircraft Editor preview SHALL share one parametric SVG engine on a deep-navy `#0d2230` aerospace blueprint canvas with ISO 128-2 stroke hierarchy.
- Geometry SHALL derive strictly from real model parameters (frame stations, perimeters with floor-width fallback, segments and left/right deck coverage, real window groups, floor beams, spherical dome pressure bulkheads, aerodynamic radome/windshield/wing-fairing/empennage, and 3-tier frame tick decluttering).
- Fullscreen zoom modals and hover `scale(...)` displacement animations SHALL be removed.

## Requirement: Five-Step Pure Aircraft Body Editor
- The full-viewport Aircraft Editor SHALL contain strictly 5 aircraft-body steps (`01 机身骨架`, `02 结构几何`, `03 壁面与物性`, `04 气密地板`, `05 透明面`), decoupling operating scenario packs to the main workbench and Envelope view.
- Editor styling MUST consume `--ds-*` tokens with clear button hierarchy, zebra-striped tables with sticky headers/first/action columns, `1px` hairline splitter, and live deep-navy parametric CAD & `SECTION A-A` previews.
