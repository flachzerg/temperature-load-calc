# Design: TNO CAD Production-Line Left Rail & Fleet Blueprint Catalog

## Visual References (GFlow Nano3 Mockups)
Generated design references stored locally (git-ignored) under `tmp/tno-rail-designs/`:
1. `tmp/tno-rail-designs/01-tno-cad-production-rail.jpg`: Full desktop workbench fusing the dark `#07141a` phosphor-cyan (`#28d7b8`) TNO CAD production-line left rail and pitch-dark (`#060d12`) HOI4 additive breakdown hover card with the bright `#f6f8fa` ReactFlow calculation canvas and clean white shadcn/ui right inspector.
2. `tmp/tno-rail-designs/02-tno-fleet-blueprint-catalog.jpg`: TNO CAD Model Catalog (`机型图谱`) drawer showing dynamically rendered wireframe blueprints across heterogeneous aircraft and non-aircraft domains (`78 座大型客机 65 框`, `2026-12-20 交接包`, `教材例 3-1`, `四温区支线客机`, `设备舱稳态换热`), alongside the `equipment_bay` generic TNO production-line rail with its own HOI4 breakdown card.

## Architecture & Component Boundaries

### 1. Registered UI Primitive Addition
- Add `frontend/src/components/ui/hover-card.tsx` wrapping `HoverCard` from the already installed `radix-ui@1.4.3`.
- All controls inside the left rail and catalog strictly reuse registered `frontend/src/components/ui/*` primitives (`Button`, `Badge`, `HoverCard`, `Popover`, `Switch`, `Input`, `ScrollArea`, `Separator`, `Tooltip`) and `lucide-react` icons.

### 2. Domain UI Plugin Slot Contract (`frontend/src/workbench/domainUI.js`)
Extend the optional domain UI plugin contract with two non-breaking optional slots:
- `productionLines`: Optional React component rendering domain-specific TNO production-line cards inside `TnoProductionRail`.
  - Props: `{project, resolved, catalog, current, stale, busy, blueprint, onCommitProject, onSelectNode, onNavigateEditor, onHoverPart}`
  - When absent (e.g., `equipment_bay` or any future unregistered domain), `TnoProductionRail` automatically renders `GenericProductionLines` purely from `catalog.model_fields`, `catalog.entity_schemas`, `catalog.view_projection`, `project`, and `current`.
- `catalogSilhouette`: Optional function `(preset) => ReactNode` for domain-specific vector CAD silhouettes in `TnoFleetCatalog` (falls back to a crisp generic isometric CAD chassis/network SVG when absent, never branching on hardcoded domain or aircraft IDs).

### 3. Left Rail Layout & Compatibility (`frontend/src/workflow.jsx`, `frontend/src/workflow/workbench.css`)
- Width budget:
  - Expanded left rail: `300px` (`LEFT = 300`, `RAIL = 36` when collapsed).
  - Auto-collapse threshold remains computed dynamically from `studioW < CENTER + leftWidth + sidebarWidth` so the center ReactFlow canvas always preserves >= `512px` usable width.
- Header strip inside `TnoProductionRail`:
  - Compact dark TNO top bar with:
    - Tab buttons: `生产线` (`data-rail-tab="lines"`, default active) and `工况` (`data-rail-tab="cases"`).
    - `机型图谱` popover trigger (`data-testid="tno-fleet-catalog-trigger"`) when multiple presets/files are available (passed via `fleetCatalog` prop from `App` in `main.jsx`).
    - Existing collapse button (`data-testid="toggle-case-rail"`).
  - Compact active-case strip directly beneath the header (`data-testid="tno-active-case-bar"`):
    - Displays active case label + key primary metric (e.g. `+6,947 W` or `412.5 W`).
    - When domain exposes extremes (e.g. `air_hot` / `air_cold` or `view.extremes`), renders compact one-click extreme jump buttons (`热` / `冷` or manifest extreme icons) and a quick jump to the full `工况` tab.
- **Preserving live DOM contracts**:
  - In `生产线` tab (default): Line 01 renders the domain's `blueprint` (`[data-testid="aircraft-blueprint"]` with all `[data-cad-part]` and `[data-cad-frame]` elements mounted and clickable on initial load!).
  - In `工况` tab: Mounts the existing `Cases` / `GenericCases` body cleanly (keeping filter, mode scope, extreme bookmarks, 3-column sorting, and scenario set switching intact). Keeping the case tree mounted (CSS `hidden` when inactive) preserves scroll/filter state across tab switches.

### 4. TNO Design System Tokens (`frontend/src/workbench/production/tno-rail.css`)
Scoped strictly under `.tno-rail` and `.tno-popover` / `.tno-hover-card` so the light-mode center canvas and right inspector remain untouched:
- Background: `#07141a` with subtle 16px phosphor grid (`rgba(40, 215, 184, 0.06)`).
- Surface card: `#0a1c24` with `1px solid rgba(40, 215, 184, 0.28)`; hovered/active `#0e2833` with `1px solid #28d7b8` and subtle glow `0 0 12px rgba(40, 215, 184, 0.18)`.
- Accents: Phosphor cyan `#28d7b8`, bright ice `#9ceee2`, amber readout `#fbbf24`, emerald positive `#34d399`, coral warning `#f87171`.
- Typography: Monospace (`var(--font-mono)`, `tabular-nums`) for all indices (`01`, `02`), numeric steppers, metrics, and HOI4 hover breakdowns.
- Reduced motion: Respect `@media (prefers-reduced-motion: reduce)`.
- Zero `U+00B7` middle dots anywhere; use `/` or spaces or `m² K/W`.

### 5. Live Parameter Mutation & Single-Source Consistency
- Every stepper (`[-]` / `[+]`) and quick `Switch` commits through the exact same `commitProject(next)` pipeline used by `ParameterPanel` and `EntityEditors`:
  - Marks workspace dirty (`#status[data-state="dirty"]`), updates pending changes popover, supports instant `Ctrl+Z` / `Ctrl+Y` undo/redo, and triggers instant `/api/model/resolve` geometry/stack preview for v3 models.
  - v2 Thermal Cabin mutations:
    - Wall insulation stepper edits `project.aircraft.insulation.nominal_thickness_m` (clamped `>= 0.001 m`, step `1 mm` for `x1` / `5 mm` for `x5`).
    - Glazing windshield stepper edits BOTH `glazing_conduction.windshield.count` and `glazing_optical.windshield.count` (preserving bidirectional sync!).
    - Equipment quick toggle toggles `loads.equipment` node `enabled` cleanly via `project.workflow.nodes`.
  - v3 Parametric Thermal Cabin mutations:
    - Wall stack stepper edits the active segment's compressible insulation layer thickness (or first solid/air layer if none compressible) via `saveWall(...)` from `layers/walls.js` (zero duplicate stack logic!).
    - Floor switch edits `project.model.project_floor_enabled` (reusing `floorActive` from `geometry/model.js`).
    - Glazing stepper edits the primary window entity `count` (`>= 0`, step `1` / `5`) in `project.model.windows`.
    - Bottom dashed `+` card opens a compact Radix `Popover` letting the user add a new segment, bulkhead, window, or floor entity and jumps directly to the corresponding right-side entity editor!
  - Generic Domain (`equipment_bay` & any future domain) mutations:
    - Model-field line steppers mutate the first numeric `model_fields` entry via `writeBinding` from `workbench/forms/bindings.js`.
    - Entity-collection line cards mutate numeric entity fields (e.g. rated power / thickness / count) and let the bottom dashed `+` card add a new row using the exact schema defaults from `entity_schemas`!

### 6. Dynamic Programmatic CAD Silhouettes (`TnoFleetCatalog`)
- Never hardcode preset IDs! Silhouettes inspect structural properties dynamically:
  - If `domain_id === "thermal_cabin"` (via plugin `catalogSilhouette`):
    - Inspects frame count, fuselage length (`x_m` span), zone count, window count, and floor presence to render a crisp proportional wireframe profile (e.g., long 65-frame twin-aisle/regional fuselage vs compact 23-frame business jet vs short single-zone canopy) with real callout ticks (`Fr.first-last`, `L m`, `N Zones`, `M Cases`).
  - For any other domain (fallback in `TnoFleetCatalog`):
    - Renders an isometric wireframe enclosure / node-graph schematic scaled from `node_catalog.length`, `entity_schemas.length`, and `scenarios.length` with real manifest telemetry badges (`N 节点`, `M 实体表`, `K 工况`).
