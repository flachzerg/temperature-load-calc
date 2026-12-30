# Workbench Modern v5 Design

## 1. Single-Row Compact Horizontal Inspector (`domains/thermal_cabin/design/`)
- Add `inline` (horizontal single-row) mode to `DockField` in `BodySkeletonPanel.jsx`:
  - Renders `<div className="ad-field-inline">` (`display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 28px;`).
  - Left: clean Chinese label (`ad-field-inline-label`, single line, muted secondary ink).
  - Right: compact fixed/flexible control wrapper (`ad-field-inline-ctrl`) with input/select (`height: 26px`) and inline muted unit suffix (`ad-inline-unit`) seated cleanly inside/beside the control.
- Apply `inline` mode to all fields in `SegmentAssemblyPanel.jsx` so all 3 columns (`位置与面积`, `壁板与隔热层`, `舷窗、地板与内热源`) fit cleanly above the fold at 1440×940.

## 2. Modern Progressive Disclosure Component (`AdvancedDisclosure`)
- Built on Radix `@/design-system/index.js` `Collapsible`, `CollapsibleTrigger`, `CollapsibleContent` (zero native `<details>` or ugly `▶` glyphs).
- Visual anatomy (Linear / Figma Inspector style):
  - Trigger button: soft `--wb-bg-subtle` rounded container (`border-radius: var(--wb-radius-composer)`, `1px solid var(--wb-border-hairline)`), left `SlidersHorizontal` icon (`13px`), crisp title (`更多壁板参数` / `更多地板参数`), muted summary chips showing active/default values (`蒙皮 1.5 mm`, `气隙 8/0`, `导热 0.038`), and right rotating `ChevronDown` (`13px`, rotates 180deg when open).
  - Expanded body: clean hairline divider + compact single-row controls inside the same rounded surface.
- Used in:
  - `SegmentAssemblyPanel.jsx`: Col 2 (`更多壁板参数`: skin thickness, insulation conductivity, outer/inner air gaps, trim thickness, link to full materials library) and Col 3 (`更多地板参数`: floor area override, underfloor temperature override).
  - `FramesStringersPanel.jsx`: compact pill toggle `更多列` in header to reveal/hide low-frequency columns (`根宽`, `周长系数`, `隔框类型`) & stringer manual-override columns (`有效总长`, `交叉数`, `根宽`).
  - `WallPropertiesPanel.jsx` & `FloorGlazingLoadsPanel.jsx`: fold wall bands (`wall.bands`) and specialist radiation/emissivity/deicing/leakage blocks using the same modern `AdvancedDisclosure` visual language.

## 3. True Thermal Heatmap on CAD Blueprint (`BlueprintViewport.jsx` + `blueprint-viewport.css`)
- Rename toggle button `热流叠加` -> `热图` (`data-testid="blueprint-heat-overlay-toggle"`).
- Resolve per-segment signed thermal loads (`segmentThermalMap`) using full compatibility:
  1. `current.segment_loads` (array or keyed object)
  2. Proportional/direct zone fallback via `current.sankey.targets` (`total_w ?? value_w ?? value ?? target[zone.key]`) or `current.cockpit_w` / `current.cabin_w`.
- Inside `clipPath={hullClipId}`: when `heatOverlay` is true and a segment has a finite load `w`, paint `.bpv-seg-band` with a crisp translucent heatmap fill (`data-heat-tone="hot" | "cold" | "neutral"`) using `color-mix(in srgb, var(--wb-thermal-hot|cold) <alpha>%, transparent)` where `alpha` scales smoothly from `12%` to `38%` by `Math.abs(w) / maxAbsW`.
- Keep fuselage heatmap fills visible even when `selectionCallout` is active (only hide floating top callout pills when they would overlap `selectionCallout` or `heatLink`).
- Render a clean bottom-left SVG/HTML micro scale bar (`散热` [cold -> neutral -> hot gradient] `得热`, `data-testid="blueprint-heat-legend"`) when `heatOverlay` is active with solved loads.
- Sankey hover highlight (`heatLink`): set `data-heat-sign="hot" | "cold"` so heat-loss paths highlight in `--wb-thermal-cold` and heat-gain paths highlight in `--wb-thermal-hot`.

## 4. Full-Pill Slider Geometry (`tabs-bar.css` + `workbench.css`)
- Ensure `.dock-tabs.dock-tabs-slider .wf-sliding-indicator` has `border-radius: var(--wb-radius-pill);` (`top: 3px; bottom: 3px;`), matching the outer `999px` pill track seamlessly across all 3 themes.

## 5. Decluttered `ScenarioWorkbench` & Modern Row Drawer
- Remove the `恢复系数 f` column from the main scenario table completely.
- Main table columns: `工况名称`, `模式`, `外界天气`, `高度 m`, `速度 <unit>`, `外温 / 蒙皮 / 日照`, `舱温 °C`, `总热负荷 W`, `操作`.
- Expanded row renders a sleek inset card with left `--wb-brand-primary` accent stripe and a 3-tab pill segmented control:
  - `分舱舱温`: per-zone cabin temperature overrides.
  - `高级计算参数`: `蒙皮温度算法` (`按气动加热自动计算` / `等于外界气温` / `手动输入`), `气动恢复系数` (`固定值 0.18` / `按高度查表` / `曲线拟合` + numeric input when fixed), `冷天不计日照` (`Switch`), `蒙皮温度覆写`, `太阳辐照覆写`, `地面风速`, `舱内气压`.
  - `计算明细`: plain-Chinese derived telemetry (`声速`, `大气压`, `马赫数`, `恢复系数`, `蒙皮温度算法`, `日照算法`).

## 6. Version Tag Removal & Codebase-Wide Plain-Chinese Copy
- Remove all visible `v1 / v2 / vN` pills, badges, and button text in `FleetRail.jsx`, `BodySkeletonPanel.jsx`, `workflow.jsx`, `main.jsx`; keep `data-revision={revision}` attribute on `[data-fleet-item]` for tests.
- Apply full Helium copy replacement list across `SegmentAssemblyPanel`, `BodySkeletonPanel`, `AircraftDesignDock`, `FramesStringersPanel`, `WallPropertiesPanel`, `FloorGlazingLoadsPanel`, `StackSection`, `FloorSectionSVG`, `designIndex`, `BlueprintViewport`, `cadEngine`, `PhysicsOptionsBar`, `StaticFlowchartDock`, `HeatBreakdown`, `Envelope3D`, `Envelope`, `envelopeModel`, `ScenarioWorkbench`, `HandoffBatchGeneratorDialog`, `SaveBeforeCalculateDialog`, `TnoHoverBreakdown`, `VerticalUtilityRail`.
