import React, {useMemo, useState} from "react";
import {ArrowUpRight, Compass, Layers, Plus, Sparkles, Trash2} from "lucide-react";
import {
  AppTooltip,
  Badge,
  Button,
  SegmentedControl,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/design-system/index.js";
import {applyGrid, beamFields, floorLayers, makeRow, rowReferenced} from "../editor/editorModel.js";
import {FloorSectionSVG} from "../layers/FloorSectionSVG.jsx";
import {
  AdvancedDisclosure,
  DockCaption,
  DockField,
  DockPasteDialog,
  DockSection,
  DockSegmentBar,
  cleanText,
  formatNum,
  optionPairs,
} from "./BodySkeletonPanel.jsx";

export const FLOOR_TEMPLATES = Object.freeze([
  {value: "handoff_wingbox", label: "中央翼盒"},
  {value: "layered_beam", label: "货舱与分层梁"},
  {value: "specified_u", label: "指定 U 值"},
]);

/**
 * Normalize a 3D window outward normal vector to unit length (|n| = 1).
 * Returns null if the vector is incomplete or near-zero.
 * @param {unknown} normal
 * @returns {?number[]}
 */
export function normalizeNormalVector(normal) {
  if (!Array.isArray(normal) || normal.length !== 3 || !normal.every(Number.isFinite)) return null;
  const mag = Math.hypot(normal[0], normal[1], normal[2]);
  if (!Number.isFinite(mag) || mag <= 1e-12) return null;
  return normal.map((v) => Number((v / mag).toFixed(6)));
}

/**
 * Apply one of the three structural floor templates without erasing previously entered parameters.
 * @param {object} floor
 * @param {"handoff_wingbox"|"layered_beam"|"specified_u"} method
 * @returns {object}
 */
export function applyFloorTemplate(floor, method) {
  const next = structuredClone(floor ?? {});
  next.enabled = true;
  next.method = method;
  next.adjacent = {...(next.adjacent ?? {})};

  if (method === "handoff_wingbox") {
    for (const [key] of floorLayers.slice(0, 3)) {
      next[key] = {...(next[key] ?? {}), enabled: true};
    }
    next.adjacent.kind = "external";
    if (!next.adjacent.label) next.adjacent.label = "中央翼盒";
    next.adjacent.temp_mode = "wingbox";
  } else if (method === "layered_beam") {
    if (!next.adjacent.kind) next.adjacent.kind = "external";
    if (next.adjacent.kind === "external") {
      if (!next.adjacent.label) next.adjacent.label = "货舱";
      if (!next.adjacent.temp_mode || next.adjacent.temp_mode === "wingbox") next.adjacent.temp_mode = "ambient";
    } else {
      next.adjacent.temp_mode = "adjacent";
    }
  }
  return next;
}

const SOLAR_MODES = [
  ["max_projection", "最大投影扫描"],
  ["side_independent", "侧向独立照射"],
  ["direct", "给定太阳方向"],
];

const WINGBOX_FIELDS = [
  ["length_m", "翼盒长", "m"],
  ["beam_height_m", "梁高", "m"],
  ["beam_thickness_m", "梁厚", "m"],
  ["beam_spacing_m", "梁间距", "m"],
  ["beam_count", "梁数", ""],
  ["cavity_count", "夹层数", ""],
  ["outside_h_w_m2_k", "外侧换热系数", "W/(m² K)"],
  ["effective_emissivity", "有效发射率", ""],
];

/**
 * Panel 4: Airtight Floor, Glazing & Internal Heat Loads (`FloorGlazingLoadsPanel`).
 * Combines airtight floor templates + real-time `FloorSectionSVG` cross-section, solar projection
 * policy + glazing table (with optical accordion & normal vector normalization + jump to area closure),
 * installed internal heat loads (`model.internal_loads`), and Ch.3 additional boundary hardware.
 *
 * @param {{ctx: object}} props
 * @returns {React.JSX.Element}
 */
export function FloorGlazingLoadsPanel({ctx}) {
  const {project, model, segment, segmentBase, terms} = ctx;
  const [expandedWindowId, setExpandedWindowId] = useState(null);

  const floorPath = `${segmentBase}.floor`;
  const floor = segment?.floor;
  const adjacent = floor?.adjacent ?? {};
  const windowsPath = `${segmentBase}.windows`;
  const windows = segment?.windows ?? [];
  const internalLoads = model.internal_loads ?? [];

  const zoneOptions = useMemo(() => optionPairs(model.zones, "温区"), [model.zones]);
  const otherZoneOptions = useMemo(
    () => optionPairs(model.zones.filter((z) => z.id !== segment?.zone_id), "温区"),
    [model.zones, segment?.zone_id],
  );
  const stringerOptions = useMemo(() => optionPairs(model.stringer_stations, "桁"), [model.stringer_stations]);
  const segmentOptions = useMemo(() => optionPairs(model.segments, terms.segment), [model.segments, terms.segment]);
  const surfaceOptions = useMemo(
    () =>
      model.segments.flatMap((s, idx) => [
        [s.id, cleanText(s.name) || `${terms.segment} ${idx + 1}`],
        ...optionPairs(s.windows, "窗组").map(([id, name]) => [id, `${cleanText(s.name) || idx + 1} ${name}`]),
      ]),
    [model.segments, terms.segment],
  );

  const glazingExtTarget = Boolean(
    ctx.focusTarget?.startsWith(`${windowsPath}.`) &&
      /\.(secondary_inward_fraction|optical_layers)$/.test(ctx.focusTarget),
  );
  const hardwareExtTarget = /^model\.(internal_radiations|deicing_systems|leakage_paths)\b/.test(ctx.focusTarget ?? "");

  const totalInternalHeatW = useMemo(
    () =>
      internalLoads.reduce((sum, row) => {
        const people = Number.isFinite(row.people_count) && Number.isFinite(row.per_person_w)
          ? row.people_count * row.per_person_w
          : 0;
        const equip = Number.isFinite(row.equipment_w) ? row.equipment_w : 0;
        return sum + people + equip;
      }, 0),
    [internalLoads],
  );

  /** Focus the floor input field corresponding to a clicked SVG layer. @param {string} layerKey */
  function handleFloorLayerPick(layerKey) {
    if (!floor) return;
    if (layerKey === "specified_u_w_m2_k") {
      ctx.jump("floor_glazing", `${floorPath}.specified_u_w_m2_k`);
      return;
    }
    if (layerKey === "beam") {
      const target = floor.method === "handoff_wingbox"
        ? `${floorPath}.wingbox.beam_height_m`
        : `${floorPath}.beam.fin_length_m`;
      ctx.jump("floor_glazing", target);
      return;
    }
    ctx.jump("floor_glazing", `${floorPath}.${layerKey}.thickness_m`);
  }

  /** Batch paste windows from spreadsheet text. @param {string} text @returns {string} */
  function handlePasteWindows(text) {
    const cols = [
      {key: "name", label: "窗组名", text: true},
      {key: "count", label: "数量"},
      {key: "area_m2", label: "单片面积"},
      {key: "u_w_m2_k", label: "传热系数"},
      {key: "transmittance", label: "透射率"},
    ];
    try {
      ctx.set(windowsPath, applyGrid(windows, text, cols, (i) => makeRow("windows", i)));
      return "";
    } catch (err) {
      if (!(err instanceof RangeError || err instanceof TypeError || err instanceof SyntaxError)) throw err;
      return err.message;
    }
  }

  return (
    <div className="ad-panel-stack" data-testid="panel-floor-glazing">
      {/* Shared Segment Switcher for Floor & Glazing */}
      <DockSegmentBar ctx={ctx} />

      {/* 1. Airtight Floor Section */}
      <DockSection
        title="气密地板换热"
        badge={model.floor_enabled ? "全局启用" : "全局关闭"}
        path="model.floor_enabled"
        actions={
          <DockField
            ctx={ctx}
            path="model.floor_enabled"
            label="考虑地板换热"
            toggle
          />
        }
      >
        {!model.floor_enabled ? (
          <div className="ad-empty-note">已关闭全局地板换热计算（参数已保留，可随时重新开启）。</div>
        ) : !floor ? (
          <div className="ad-empty-note">请先添加{terms.segment}以配置地板。</div>
        ) : (
          <div className="ad-panel-stack ad-panel-stack-tight" data-path={floorPath}>
            <div className="ad-floor-head-bar">
              <DockField
                ctx={ctx}
                path={`${floorPath}.enabled`}
                label={`${cleanText(segment.name) || terms.segment} 启用地板`}
                toggle
              />
              {floor.enabled && (
                <SegmentedControl
                  size="xs"
                  value={floor.method || "layered_beam"}
                  onValueChange={(method) => ctx.set(floorPath, applyFloorTemplate(floor, method))}
                  aria-label="地板计算方式"
                  data-testid="floor-template-switcher"
                  options={FLOOR_TEMPLATES}
                />
              )}
            </div>

            {floor.enabled && (
              <>
                {/* Real-time Bauhaus dual-channel SVG cross-section (hidden for specified_u) */}
                {floor.method !== "specified_u" && (
                  <FloorSectionSVG
                    floor={floor}
                    active={Boolean(model.floor_enabled && floor.enabled)}
                    onSelectLayer={handleFloorLayerPick}
                  />
                )}

                {/* Floor Boundary & Position */}
                <div className="ad-inline-grid">
                  <DockField ctx={ctx} inline path={`${floorPath}.area_m2`} label="地板面积" unit="m²" min={0} />
                  <DockField
                    ctx={ctx}
                    inline
                    path={`${floorPath}.position.mode`}
                    label="位置基准"
                    options={[["height", "高度"], ["stringer", "桁位"]]}
                  />
                  {floor.position?.mode === "stringer" ? (
                    <DockField
                      ctx={ctx}
                      inline
                      path={`${floorPath}.position.stringer_id`}
                      label="对应桁位"
                      options={stringerOptions}
                    />
                  ) : (
                    <DockField ctx={ctx} inline optional path={`${floorPath}.position.height_m`} label="地板高度" unit="m" />
                  )}
                  <DockField
                    ctx={ctx}
                    inline
                    path={`${floorPath}.adjacent.kind`}
                    label="邻接边界"
                    options={[["zone", "温区"], ["external", "外部边界"]]}
                    change={(kind) =>
                      ctx.set(`${floorPath}.adjacent`, {
                        ...adjacent,
                        kind,
                        temp_mode: kind === "zone" ? "adjacent" : "ambient",
                      })
                    }
                  />
                  {adjacent.kind === "zone" ? (
                    <DockField
                      ctx={ctx}
                      inline
                      path={`${floorPath}.adjacent.zone_id`}
                      label="邻接温区"
                      options={otherZoneOptions}
                    />
                  ) : (
                    <DockField ctx={ctx} inline optional path={`${floorPath}.adjacent.label`} label="邻接名称" text />
                  )}
                  <DockField
                    ctx={ctx}
                    inline
                    path={`${floorPath}.adjacent.temp_mode`}
                    label="边界温度"
                    options={
                      adjacent.kind === "zone"
                        ? [["adjacent", "相邻温区"]]
                        : [["ambient", "环境温度"], ["wingbox", "翼盒温度"], ["fixed", "指定温度"]]
                    }
                  />
                  {adjacent.temp_mode === "fixed" && (
                    <DockField ctx={ctx} inline path={`${floorPath}.adjacent.fixed_temp_c`} label="指定温度" unit="°C" min={-273.15} />
                  )}
                  {floor.method === "specified_u" && (
                    <DockField
                      ctx={ctx}
                      inline
                      path={`${floorPath}.specified_u_w_m2_k`}
                      label="传热系数"
                      symbol="U"
                      unit="W/(m² K)"
                      min={0}
                    />
                  )}
                </div>

                {/* Floor Layers + Wingbox / Beam Params */}
                {floor.method !== "specified_u" && (
                  <>
                    <div className="ad-sub-block">
                      <span className="ad-sub-heading">
                        <Layers size={12} aria-hidden="true" /> 地板各层材料
                      </span>
                      <div className="ad-floor-layers-list">
                        {floorLayers
                          .filter(([key]) => floor.method !== "handoff_wingbox" || key !== "felt")
                          .map(([key, name]) => {
                            const enabled = Boolean(floor[key]?.enabled);
                            return (
                              <div key={key} className="ad-floor-layer-row" data-enabled={enabled ? "true" : "false"}>
                                <DockField
                                  ctx={ctx}
                                  path={`${floorPath}.${key}.enabled`}
                                  label={name}
                                  check
                                  disabled={floor.method === "handoff_wingbox"}
                                />
                                {enabled && (
                                  <div className="ad-floor-layer-inputs">
                                    <DockField
                                      ctx={ctx}
                                      inline
                                      path={`${floorPath}.${key}.thickness_m`}
                                      label={`${name}厚度`}
                                      symbol="δ"
                                      scale={1000}
                                      unit="mm"
                                      min={0}
                                    />
                                    <DockField
                                      ctx={ctx}
                                      inline
                                      path={`${floorPath}.${key}.conductivity_w_m_k`}
                                      label={`${name}导热`}
                                      symbol="λ"
                                      unit="W/(m K)"
                                      min={0}
                                    />
                                  </div>
                                )}
                              </div>
                            );
                          })}
                      </div>
                    </div>

                    {floor.method === "handoff_wingbox" ? (
                      <div className="ad-sub-block" data-path={`${floorPath}.wingbox`}>
                        <span className="ad-sub-heading">中央翼盒梁与夹层参数</span>
                        <div className="ad-inline-grid">
                          {WINGBOX_FIELDS.map(([key, label, unit]) => (
                            <DockField
                              key={key}
                              ctx={ctx}
                              inline
                              path={`${floorPath}.wingbox.${key}`}
                              label={label}
                              unit={unit || undefined}
                              min={0}
                              max={key === "effective_emissivity" ? 1 : undefined}
                            />
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div className="ad-sub-block" data-path={`${floorPath}.beam`}>
                        <span className="ad-sub-heading">地板梁通道参数</span>
                        <div className="ad-inline-grid">
                          <DockField ctx={ctx} inline path={`${floorPath}.beam.count`} label="梁数" min={0} />
                          {beamFields.map(({key, ...props}) => (
                            <DockField key={key} ctx={ctx} inline path={`${floorPath}.beam.${key}`} min={0} {...props} />
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        )}
      </DockSection>

      {/* 2. Solar Projection Policy & Segment Windows */}
      <DockSection
        title="舷窗、风挡与日照"
        badge={`${windows.length} 窗组`}
        path="model.solar_policy"
        actions={
          segment && (
            <div className="ad-section-actions">
              <Button
                type="button"
                variant="outline"
                size="xs"
                data-testid="jump-area-closure-btn"
                onClick={() => ctx.jump("skeleton", `${segmentBase}.skin_area.value_m2`)}
              >
                查看分舱面积
                <ArrowUpRight size={12} aria-hidden="true" />
              </Button>
              <DockPasteDialog
                title="批量粘贴窗组参数"
                hint="列顺序：窗组名、数量、单片面积(m²)、传热系数 U、透射率 τ。"
                disabled={ctx.busy}
                onImport={handlePasteWindows}
              />
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={ctx.busy}
                onClick={() => ctx.set(windowsPath, [...windows, makeRow("windows", windows.length)])}
              >
                <Plus size={12} aria-hidden="true" />
                新增窗组
              </Button>
            </div>
          )
        }
      >
        <div className="ad-inline-grid ad-inline-grid-tight">
          <DockField ctx={ctx} inline path="model.solar_policy.mode" label="太阳投影策略" options={SOLAR_MODES} />
          {model.solar_policy?.mode === "direct" && (
            <>
              <DockField ctx={ctx} inline path="model.solar_policy.azimuth_deg" label="太阳方位角" unit="°" />
              <DockField ctx={ctx} inline path="model.solar_policy.elevation_deg" label="太阳高度角" unit="°" min={-90} max={90} />
            </>
          )}
        </div>

        {segment && (
          <>
            <div className="ad-table-wrap" data-path={windowsPath}>
              <Table aria-label={`${terms.segment}窗组表`} className="ad-table">
                <TableHeader>
                  <TableRow>
                    <TableHead className="ad-sticky-left">窗组名</TableHead>
                    <TableHead>数量</TableHead>
                    <TableHead><DockCaption label="单片面积" unit="m²" /></TableHead>
                    <TableHead><DockCaption label="总面积" unit="m²" /></TableHead>
                    <TableHead><DockCaption label="传热系数" symbol="U" unit="W/(m² K)" /></TableHead>
                    <TableHead><DockCaption label="透射率" symbol="τ" /></TableHead>
                    <TableHead>对称窗组</TableHead>
                    <TableHead className="ad-sticky-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {!windows.length && (
                    <TableRow>
                      <TableCell colSpan={8} className="ad-table-empty">当前{terms.segment}暂无窗组</TableCell>
                    </TableRow>
                  )}
                  {windows.map((win, i) => {
                    const base = `${windowsPath}.${i}`;
                    const blocked = rowReferenced(project, win);
                    const totalArea = Number.isFinite(win.count) && Number.isFinite(win.area_m2)
                      ? win.count * win.area_m2
                      : null;
                    const focusedInside = Boolean(
                      ctx.focusTarget?.startsWith(`${base}.optical`) || ctx.focusTarget?.startsWith(`${base}.normal`),
                    );
                    const isOpen = expandedWindowId === win.id || focusedInside;
                    const normalArr = win.normal ?? [null, null, null];
                    const mag = normalArr.every(Number.isFinite) ? Math.hypot(...normalArr) : null;
                    const unitOk = mag != null && Math.abs(mag - 1) <= 0.005;
                    const canNormalize = mag != null && mag > 1e-12;
                    const solarSwitchOn = ctx.project?.workflow?.options?.switches?.solar_radiation !== false;
                    const effOptArea = win.optical_override
                      ? (win.optical_count ?? 0) * (win.optical_area_m2 ?? 0)
                      : (win.count ?? 0) * (win.area_m2 ?? 0);
                    const needsNormal = solarSwitchOn && Number.isFinite(win.transmittance) && win.transmittance > 0 && effOptArea > 0;
                    const normalBadgeTone = unitOk ? "is-pass" : needsNormal ? "is-fail" : "is-muted";
                    const normalBadgeLabel = mag != null
                      ? `|n| = ${formatNum(mag, 3)}`
                      : needsNormal
                        ? "|n| 未填"
                        : solarSwitchOn
                          ? "无太阳透射"
                          : "太阳辐射已关";

                    return (
                      <React.Fragment key={win.id ?? i}>
                        <TableRow
                          data-path={base}
                          data-state={ctx.activePartId === win.id ? "selected" : undefined}
                          onClick={() => ctx.pickPart("windows", win.id, base)}
                        >
                          <TableCell className="ad-sticky-left">
                            <DockField ctx={ctx} cell path={`${base}.name`} label="窗组名" text />
                          </TableCell>
                          <TableCell><DockField ctx={ctx} cell path={`${base}.count`} label="窗数量" min={0} /></TableCell>
                          <TableCell><DockField ctx={ctx} cell path={`${base}.area_m2`} label="单片面积" min={0} /></TableCell>
                          <TableCell className="ad-derived-cell">{formatNum(totalArea, 3)}</TableCell>
                          <TableCell><DockField ctx={ctx} cell path={`${base}.u_w_m2_k`} label="窗传热系数" min={0} /></TableCell>
                          <TableCell><DockField ctx={ctx} cell path={`${base}.transmittance`} label="窗透射率" min={0} max={1} /></TableCell>
                          <TableCell><DockField ctx={ctx} cell path={`${base}.symmetric`} label="对称窗组" toggle /></TableCell>
                          <TableCell className="ad-sticky-right" onClick={(e) => e.stopPropagation()}>
                            <div className="ad-row-tools">
                              <Button
                                type="button"
                                variant={isOpen ? "secondary" : "ghost"}
                                size="xs"
                                aria-expanded={isOpen}
                                data-testid={`window-optical-toggle-${i}`}
                                onClick={() => setExpandedWindowId(isOpen ? null : win.id)}
                              >
                                <Compass size={12} aria-hidden="true" />
                                光学
                              </Button>
                              <AppTooltip label={blocked ? "已被防冰系统引用，无法删除" : "删除窗组"} side="top">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  className="ad-delete-btn"
                                  disabled={ctx.busy || blocked}
                                  aria-label={`删除窗组 ${cleanText(win.name) || i + 1}`}
                                  onClick={() => ctx.set(windowsPath, windows.filter((_, idx) => idx !== i))}
                                >
                                  <Trash2 size={12} aria-hidden="true" />
                                </Button>
                              </AppTooltip>
                            </div>
                          </TableCell>
                        </TableRow>

                        {isOpen && (
                          <TableRow className="ad-detail-row">
                            <TableCell colSpan={8}>
                              <div className="ad-window-accordion" data-testid={`window-optical-detail-${i}`}>
                                <div className="ad-window-accordion-head">
                                  <span className="ad-sub-heading">光学几何与外法向量</span>
                                  <div className="ad-window-normal-tools">
                                    <Badge
                                      variant="outline"
                                      size="sm"
                                      className={`ad-status-badge ${normalBadgeTone}`}
                                    >
                                      {normalBadgeLabel}
                                    </Badge>
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="xs"
                                      disabled={ctx.busy || !canNormalize}
                                      data-testid={`normalize-normal-btn-${i}`}
                                      onClick={() => {
                                        const normalized = normalizeNormalVector(normalArr);
                                        if (normalized) ctx.set(`${base}.normal`, normalized);
                                      }}
                                    >
                                      <Sparkles size={11} aria-hidden="true" />
                                      法向量归一化
                                    </Button>
                                  </div>
                                </div>
                                <div className="ad-form-grid ad-form-grid-compact">
                                  <DockField ctx={ctx} path={`${base}.optical_override`} label="单独设置受照数量与面积" toggle />
                                  {win.optical_override && (
                                    <>
                                      <DockField ctx={ctx} path={`${base}.optical_count`} label="光学数量" min={0} />
                                      <DockField ctx={ctx} path={`${base}.optical_area_m2`} label="光学单片面积" unit="m²" min={0} />
                                    </>
                                  )}
                                  {["x", "y", "z"].map((axis, nIdx) => (
                                    <DockField
                                      key={axis}
                                      ctx={ctx}
                                      path={`${base}.normal.${nIdx}`}
                                      label={`法向量 ${axis}`}
                                      symbol={`n_${axis}`}
                                      min={-1}
                                      max={1}
                                    />
                                  ))}
                                </div>
                              </div>
                            </TableCell>
                          </TableRow>
                        )}
                      </React.Fragment>
                    );
                  })}
                </TableBody>
              </Table>
            </div>

            <AdvancedDisclosure title="多层光学与二次放热" summaryText="选填" forceOpen={glazingExtTarget}>
              {windows.length ? (
                <div className="ad-table-wrap">
                  <Table aria-label="舷窗多层光学参数表" className="ad-table">
                    <TableHeader>
                      <TableRow>
                        <TableHead className="ad-sticky-left">窗组</TableHead>
                        <TableHead>多层光学</TableHead>
                        <TableHead><DockCaption label={terms.secondaryInward} unit="0–1" /></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {windows.map((win, i) => {
                        const base = `${windowsPath}.${i}`;
                        const layerCount = (win.optical_layers ?? win.layers)?.length;
                        return (
                          <TableRow key={win.id ?? i} data-path={base}>
                            <TableCell className="ad-sticky-left ad-cell-label">{cleanText(win.name) || `窗组 ${i + 1}`}</TableCell>
                            <TableCell className="ad-derived-cell">{layerCount ? `${layerCount} 层` : "整体透射率"}</TableCell>
                            <TableCell>
                              <DockField
                                ctx={ctx}
                                cell
                                optional
                                path={`${base}.secondary_inward_fraction`}
                                label={terms.secondaryInward}
                                min={0}
                                max={1}
                              />
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <div className="ad-empty-note">暂无窗组</div>
              )}
            </AdvancedDisclosure>
          </>
        )}
      </DockSection>

      {/* 3. Installed Internal Heat Loads (model.internal_loads) */}
      <DockSection
        title="装机内热源"
        badge={`合计 ${formatNum(totalInternalHeatW, 1)} W`}
        path="model.internal_loads"
        actions={
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={ctx.busy}
            onClick={() =>
              ctx.set("model.internal_loads", [
                ...internalLoads,
                {
                  ...makeRow("internal_loads", internalLoads.length),
                  zone_id: model.zones[0]?.id ?? "",
                },
              ])
            }
          >
            <Plus size={12} aria-hidden="true" />
            新增内热源
          </Button>
        }
      >
        <div className="ad-table-wrap">
          <Table aria-label="装机内热源表" className="ad-table">
            <TableHeader>
              <TableRow>
                <TableHead className="ad-sticky-left">所属温区</TableHead>
                <TableHead>{terms.peopleCount}</TableHead>
                <TableHead><DockCaption label={terms.perPersonW} unit="W" /></TableHead>
                <TableHead><DockCaption label="设备功耗" unit="W" /></TableHead>
                <TableHead><DockCaption label="小计" unit="W" /></TableHead>
                <TableHead>冷工况系数</TableHead>
                <TableHead className="ad-sticky-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!internalLoads.length && (
                <TableRow>
                  <TableCell colSpan={7} className="ad-table-empty">暂无装机内热源，可点击右上角新增</TableCell>
                </TableRow>
              )}
              {internalLoads.map((load, i) => {
                const base = `model.internal_loads.${i}`;
                const subtotal =
                  (Number.isFinite(load.people_count) && Number.isFinite(load.per_person_w)
                    ? load.people_count * load.per_person_w
                    : 0) + (Number.isFinite(load.equipment_w) ? load.equipment_w : 0);
                return (
                  <TableRow key={i} data-path={base}>
                    <TableCell className="ad-sticky-left">
                      <DockField ctx={ctx} cell path={`${base}.zone_id`} label="内热源温区" options={zoneOptions} />
                    </TableCell>
                    <TableCell><DockField ctx={ctx} cell path={`${base}.people_count`} label={terms.peopleCount} min={0} /></TableCell>
                    <TableCell><DockField ctx={ctx} cell path={`${base}.per_person_w`} label={terms.perPersonW} min={0} /></TableCell>
                    <TableCell><DockField ctx={ctx} cell path={`${base}.equipment_w`} label="设备功耗" min={0} /></TableCell>
                    <TableCell className="ad-derived-cell">{formatNum(subtotal, 1)}</TableCell>
                    <TableCell><DockField ctx={ctx} cell optional path={`${base}.cold_factor`} label="冷工况系数" min={0} /></TableCell>
                    <TableCell className="ad-sticky-right">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="ad-delete-btn"
                        disabled={ctx.busy}
                        aria-label={`删除内热源 ${i + 1}`}
                        onClick={() => ctx.set("model.internal_loads", internalLoads.filter((_, idx) => idx !== i))}
                      >
                        <Trash2 size={12} aria-hidden="true" />
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </DockSection>

      {/* 4. Additional Heat Sources & Boundary Hardware */}
      <div className="ad-disclosure-section-wrap">
        <AdvancedDisclosure
          title="防冰、泄漏与内表面辐射"
          summaryChips={[
            `辐射 ${(model.internal_radiations ?? []).length}`,
            `防冰 ${(model.deicing_systems ?? []).length}`,
            `泄漏 ${(model.leakage_paths ?? []).length}`,
          ]}
          forceOpen={hardwareExtTarget}
          path="model.internal_radiations"
        >
        <div className="ad-panel-stack ad-panel-stack-tight">
          {/* 4a. Internal Longwave Radiation Pairs */}
          <DockSection
            title="内表面辐射面组"
            badge={`${(model.internal_radiations ?? []).length} 组`}
            path="model.internal_radiations"
            actions={
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={ctx.busy}
                onClick={() =>
                  ctx.set("model.internal_radiations", [
                    ...(model.internal_radiations ?? []),
                    makeRow("internal_radiations", (model.internal_radiations ?? []).length),
                  ])
                }
              >
                <Plus size={12} aria-hidden="true" />
                新增辐射面组
              </Button>
            }
          >
            <div className="ad-table-wrap">
              <Table aria-label="内表面辐射面组表" className="ad-table">
                <TableHeader>
                  <TableRow>
                    <TableHead className="ad-sticky-left">名称</TableHead>
                    <TableHead>所属温区</TableHead>
                    <TableHead>辐射{terms.segment}</TableHead>
                    <TableHead>接收{terms.segment}</TableHead>
                    <TableHead><DockCaption label="辐射面积" unit="m²" /></TableHead>
                    <TableHead>角系数</TableHead>
                    <TableHead>有效发射率</TableHead>
                    <TableHead className="ad-sticky-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {!(model.internal_radiations ?? []).length && (
                    <TableRow>
                      <TableCell colSpan={8} className="ad-table-empty">暂无辐射面组</TableCell>
                    </TableRow>
                  )}
                  {(model.internal_radiations ?? []).map((row, i) => {
                    const base = `model.internal_radiations.${i}`;
                    return (
                      <TableRow key={row.id ?? i} data-path={base}>
                        <TableCell className="ad-sticky-left"><DockField ctx={ctx} cell optional path={`${base}.name`} label="辐射面组名称" text /></TableCell>
                        <TableCell><DockField ctx={ctx} cell optional path={`${base}.zone_id`} label="所属温区" options={zoneOptions} /></TableCell>
                        <TableCell><DockField ctx={ctx} cell optional path={`${base}.source_segment_id`} label="辐射区段" options={segmentOptions} /></TableCell>
                        <TableCell><DockField ctx={ctx} cell optional path={`${base}.target_segment_id`} label="接收区段" options={segmentOptions} /></TableCell>
                        <TableCell><DockField ctx={ctx} cell optional path={`${base}.area_m2`} label="辐射面积" min={0} /></TableCell>
                        <TableCell><DockField ctx={ctx} cell optional path={`${base}.view_factor`} label="角系数" min={0} max={1} /></TableCell>
                        <TableCell><DockField ctx={ctx} cell optional path={`${base}.emissivity_eff`} label="有效发射率" min={0} max={1} /></TableCell>
                        <TableCell className="ad-sticky-right">
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            className="ad-delete-btn"
                            disabled={ctx.busy}
                            aria-label={`删除辐射面组 ${i + 1}`}
                            onClick={() =>
                              ctx.set("model.internal_radiations", (model.internal_radiations ?? []).filter((_, idx) => idx !== i))
                            }
                          >
                            <Trash2 size={12} aria-hidden="true" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </DockSection>

          {/* 4b. Deicing Systems */}
          <DockSection
            title="防冰系统"
            badge={`${(model.deicing_systems ?? []).length} 套`}
            path="model.deicing_systems"
            actions={
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={ctx.busy}
                onClick={() =>
                  ctx.set("model.deicing_systems", [
                    ...(model.deicing_systems ?? []),
                    makeRow("deicing_systems", (model.deicing_systems ?? []).length),
                  ])
                }
              >
                <Plus size={12} aria-hidden="true" />
                新增防冰系统
              </Button>
            }
          >
            <div className="ad-table-wrap">
              <Table aria-label="防冰系统表" className="ad-table">
                <TableHeader>
                  <TableRow>
                    <TableHead className="ad-sticky-left">名称</TableHead>
                    <TableHead>所属温区</TableHead>
                    <TableHead>防冰形式</TableHead>
                    <TableHead>加热表面</TableHead>
                    <TableHead><DockCaption label="加热面积" unit="m²" /></TableHead>
                    <TableHead className="ad-sticky-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {!(model.deicing_systems ?? []).length && (
                    <TableRow>
                      <TableCell colSpan={6} className="ad-table-empty">暂无防冰系统</TableCell>
                    </TableRow>
                  )}
                  {(model.deicing_systems ?? []).map((row, i) => {
                    const base = `model.deicing_systems.${i}`;
                    return (
                      <React.Fragment key={row.id ?? i}>
                        <TableRow data-path={base}>
                          <TableCell className="ad-sticky-left"><DockField ctx={ctx} cell optional path={`${base}.name`} label="防冰系统名称" text /></TableCell>
                          <TableCell><DockField ctx={ctx} cell optional path={`${base}.zone_id`} label="所属温区" options={zoneOptions} /></TableCell>
                          <TableCell>
                            <DockField
                              ctx={ctx}
                              cell
                              path={`${base}.type`}
                              label="防冰形式"
                              options={[
                                ["hot_air_jet", "热空气防冰射流"],
                                ["electric_film", "电热风挡"],
                                ["electric_wire", "电热丝风挡"],
                              ]}
                            />
                          </TableCell>
                          <TableCell><DockField ctx={ctx} cell optional path={`${base}.surface_ref_id`} label="加热表面" options={surfaceOptions} /></TableCell>
                          <TableCell><DockField ctx={ctx} cell optional path={`${base}.heat_area_m2`} label="加热面积" min={0} /></TableCell>
                          <TableCell className="ad-sticky-right">
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              className="ad-delete-btn"
                              disabled={ctx.busy}
                              aria-label={`删除防冰系统 ${i + 1}`}
                              onClick={() =>
                                ctx.set("model.deicing_systems", (model.deicing_systems ?? []).filter((_, idx) => idx !== i))
                              }
                            >
                              <Trash2 size={12} aria-hidden="true" />
                            </Button>
                          </TableCell>
                        </TableRow>
                        <TableRow className="ad-detail-row">
                          <TableCell colSpan={6}>
                            <div className="ad-form-grid ad-form-grid-compact ad-deicing-detail">
                              {row.type === "hot_air_jet" ? (
                                <>
                                  <DockField
                                    ctx={ctx}
                                    optional
                                    path={`${base}.geometry`}
                                    label="射流表面"
                                    options={[["flat", "平面"], ["curved", "曲面"]]}
                                  />
                                  <DockField ctx={ctx} optional path={`${base}.slot_width_b_m`} label="喷口宽度" symbol="b" unit="m" min={0} />
                                  <DockField ctx={ctx} optional path={`${base}.jet_length_x_m`} label="射流长度" symbol="x" unit="m" min={0} />
                                </>
                              ) : (
                                <>
                                  <DockField ctx={ctx} optional path={`${base}.max_power_density_w_m2`} label="最大功率密度" unit="W/m²" min={0} />
                                  <DockField ctx={ctx} optional path={`${base}.inward_fraction`} label={terms.inwardFraction} min={0} max={1} />
                                  <DockField ctx={ctx} optional path={`${base}.target_inner_temp_c`} label="目标内表面温度" unit="°C" min={-273.15} />
                                </>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      </React.Fragment>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </DockSection>

          {/* 4c. Air Leakage Paths */}
          <DockSection
            title="空气密封泄漏通道"
            badge={`${(model.leakage_paths ?? []).length} 条`}
            path="model.leakage_paths"
            actions={
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={ctx.busy}
                onClick={() =>
                  ctx.set("model.leakage_paths", [
                    ...(model.leakage_paths ?? []),
                    makeRow("leakage_paths", (model.leakage_paths ?? []).length),
                  ])
                }
              >
                <Plus size={12} aria-hidden="true" />
                新增泄漏通道
              </Button>
            }
          >
            <div className="ad-table-wrap">
              <Table aria-label="空气密封泄漏通道表" className="ad-table">
                <TableHeader>
                  <TableRow>
                    <TableHead className="ad-sticky-left">名称</TableHead>
                    <TableHead>所属温区</TableHead>
                    <TableHead>密封位置</TableHead>
                    <TableHead>泄漏方向</TableHead>
                    <TableHead><DockCaption label="等效孔口面积" unit="m²" /></TableHead>
                    <TableHead><DockCaption label="允许漏气率" unit="kg/s" /></TableHead>
                    <TableHead><DockCaption label="参考压差" unit="Pa" /></TableHead>
                    <TableHead className="ad-sticky-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {!(model.leakage_paths ?? []).length && (
                    <TableRow>
                      <TableCell colSpan={8} className="ad-table-empty">暂无密封泄漏通道</TableCell>
                    </TableRow>
                  )}
                  {(model.leakage_paths ?? []).map((row, i) => {
                    const base = `model.leakage_paths.${i}`;
                    return (
                      <TableRow key={row.id ?? i} data-path={base}>
                        <TableCell className="ad-sticky-left"><DockField ctx={ctx} cell optional path={`${base}.name`} label="泄漏通道名称" text /></TableCell>
                        <TableCell><DockField ctx={ctx} cell optional path={`${base}.zone_id`} label="所属温区" options={zoneOptions} /></TableCell>
                        <TableCell><DockField ctx={ctx} cell optional path={`${base}.location_type`} label="密封位置" text /></TableCell>
                        <TableCell>
                          <DockField
                            ctx={ctx}
                            cell
                            path={`${base}.direction`}
                            label="泄漏方向"
                            options={[["outflow", "冷气外泄"], ["inflow", "外气渗入"]]}
                          />
                        </TableCell>
                        <TableCell><DockField ctx={ctx} cell optional path={`${base}.equivalent_orifice_area_m2`} label="等效孔口面积" min={0} /></TableCell>
                        <TableCell><DockField ctx={ctx} cell optional path={`${base}.allowable_leak_rate_kg_s`} label="允许漏气率" min={0} /></TableCell>
                        <TableCell><DockField ctx={ctx} cell optional path={`${base}.ref_delta_p_pa`} label="参考压差" min={0} /></TableCell>
                        <TableCell className="ad-sticky-right">
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            className="ad-delete-btn"
                            disabled={ctx.busy}
                            aria-label={`删除泄漏通道 ${i + 1}`}
                            onClick={() =>
                              ctx.set("model.leakage_paths", (model.leakage_paths ?? []).filter((_, idx) => idx !== i))
                            }
                          >
                            <Trash2 size={12} aria-hidden="true" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </DockSection>
        </div>
        </AdvancedDisclosure>
      </div>
    </div>
  );
}
