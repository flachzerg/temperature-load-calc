import React, {useMemo} from "react";
import {Plus, RotateCcw, Trash2} from "lucide-react";
import {
  AppTooltip,
  Button,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/design-system/index.js";
import {get, makeRow} from "../editor/editorModel.js";
import {StackSection} from "../layers/StackSection.jsx";
import {FuselagePartitionSlider} from "./FuselagePartitionSlider.jsx";
import {
  AdvancedDisclosure,
  BodySkeletonPanel,
  DockCaption,
  DockField,
  cleanText,
  formatNum,
} from "./BodySkeletonPanel.jsx";

const UNDERFLOOR_OPTIONS = [
  ["none", "无"],
  ["wingbox_carrythrough", "中央翼盒"],
  ["cargo_bay", "下方货舱"],
  ["ambient_belly", "机腹外环境"],
];

/** Estimate simple steady-state 1D wall U-value (W/(m^2 K)) for live inspector preview. */
export function estimateWallUValue(model, seg) {
  const td = model?.thermal_defaults ?? {};
  const ns = seg?.wall?.net_skin ?? {};
  const skinT = ns.skin?.thickness_m ?? td.skin_thickness_m ?? 0.0015;
  const skinK = ns.skin?.conductivity_w_m_k ?? td.skin_conductivity_w_m_k ?? 120;
  const insT = ns.insulation?.thickness_m ?? td.insulation_thickness_m ?? 0.05;
  const insK = ns.insulation?.conductivity_w_m_k ?? td.insulation_conductivity_w_m_k ?? 0.038;
  const linerT = ns.liner?.thickness_m ?? td.liner_thickness_m ?? 0.003;
  const linerK = ns.liner?.conductivity_w_m_k ?? td.liner_conductivity_w_m_k ?? 0.24;
  const hIn = td.cabin_h_w_m2_k ?? 12;
  const outerGapR = ns.outer_gap?.enabled
    ? (ns.outer_gap.thickness_mode === "equivalent_r"
      ? (ns.outer_gap.equivalent_r_m2_k_w ?? 0)
      : ((ns.outer_gap.thickness_m ?? 0) / 0.026))
    : 0;
  const innerGapR = ns.inner_gap?.enabled
    ? (ns.inner_gap.thickness_mode === "equivalent_r"
      ? (ns.inner_gap.equivalent_r_m2_k_w ?? 0)
      : ((ns.inner_gap.thickness_m ?? 0) / 0.026))
    : 0;
  const rTotal = (skinK > 0 ? skinT / skinK : 0)
    + (insK > 0 ? insT / insK : 0)
    + (linerK > 0 ? linerT / linerK : 0)
    + Math.max(0, outerGapR)
    + Math.max(0, innerGapR)
    + (hIn > 0 ? 1 / hIn : 0.08);
  return rTotal > 0 ? 1 / rTotal : null;
}

/**
 * Spatial-first single-screen 3-column thermal inspector for one selected cabin segment.
 * Uses ultra-compact single-row horizontal fields and modern progressive disclosure so all
 * 3 columns fit comfortably above the fold at 1440x940.
 *
 * @param {{
 *   ctx: object,
 *   showDefaults?: boolean,
 *   onSelectDefaults?: (flag: boolean) => void,
 *   onOpenDetailedWall?: () => void,
 * }} props
 * @returns {React.JSX.Element}
 */
export function SegmentAssemblyPanel({
  ctx,
  showDefaults = false,
  onSelectDefaults,
  onOpenDetailedWall,
}) {
  const {model, resolved, segment, segmentIndex, segmentBase} = ctx;
  const frames = useMemo(
    () => (model.frame_stations ?? []).map((f, i) => [f.id, `第${cleanText(f.label) || i + 1}框`]),
    [model.frame_stations],
  );
  const zoneOptions = useMemo(
    () => (model.zones ?? []).map((z, i) => [z.id, cleanText(z.name) || `温区 ${i + 1}`]),
    [model.zones],
  );

  const resolvedSeg = resolved?.segments?.[segmentIndex] ?? null;
  const localSeg = ctx.local?.segments?.[segmentIndex] ?? null;
  const netSkinView = localSeg?.sections?.net_skin?.[0] ?? null;
  const boundZoneIndex = (model.zones ?? []).findIndex((z) => z.id === segment?.zone_id);
  const boundZone = boundZoneIndex >= 0 ? model.zones[boundZoneIndex] : null;

  const internalLoads = model.internal_loads ?? [];
  const boundLoadIndex = boundZone
    ? internalLoads.findIndex((item) => item.zone_id === boundZone.id)
    : -1;
  const boundLoad = boundLoadIndex >= 0 ? internalLoads[boundLoadIndex] : null;

  const td = model.thermal_defaults ?? {};
  const ns = segment?.wall?.net_skin ?? {};
  const insOverridden = ns.insulation?.thickness_m != null;
  const uEstimate = useMemo(() => estimateWallUValue(model, segment), [model, segment]);

  const grossA = resolvedSeg?.area_gross_m2 ?? null;
  const netA = resolvedSeg?.area_net_m2 ?? resolvedSeg?.area_net_skin_m2 ?? null;
  const rootA = resolvedSeg?.area_root_m2 ?? null;
  const glassA = resolvedSeg?.area_glass_m2 ?? resolvedSeg?.area_glazing_m2 ?? null;
  const segLengthM = useMemo(() => {
    if (Number.isFinite(resolvedSeg?.length_m)) return resolvedSeg.length_m;
    const resFrames = resolved?.frames ?? [];
    const fStart = resFrames.find((f) => f.id === segment?.bounds?.start_frame_id);
    const fEnd = resFrames.find((f) => f.id === segment?.bounds?.end_frame_id);
    if (Number.isFinite(fStart?.x_m) && Number.isFinite(fEnd?.x_m)) {
      return Math.abs(fEnd.x_m - fStart.x_m);
    }
    return null;
  }, [resolvedSeg, resolved?.frames, segment?.bounds?.start_frame_id, segment?.bounds?.end_frame_id]);

  const pctNet = grossA > 0 && Number.isFinite(netA) ? Math.max(0, Math.min(100, (netA / grossA) * 100)) : 0;
  const pctRoot = grossA > 0 && Number.isFinite(rootA) ? Math.max(0, Math.min(100, (rootA / grossA) * 100)) : 0;
  const pctGlass = grossA > 0 && Number.isFinite(glassA) ? Math.max(0, Math.min(100, (glassA / grossA) * 100)) : 0;

  const windowsPath = segmentBase ? `${segmentBase}.windows` : "";
  const windows = segment?.windows ?? [];
  const floorPath = segmentBase ? `${segmentBase}.floor` : "";
  const globalFloorEnabled = Boolean(model.floor_enabled);
  const floorEnabled = globalFloorEnabled && Boolean(get(ctx.project, `${floorPath}.enabled`));

  const effSkinM = ns.skin?.thickness_m ?? td.skin_thickness_m;
  const effInsK = ns.insulation?.conductivity_w_m_k ?? td.insulation_conductivity_w_m_k;
  const wallSummaryChips = [
    `蒙皮 ${Number.isFinite(effSkinM) ? formatNum(effSkinM * 1000, 1) : "—"}mm`,
    `导热 ${Number.isFinite(effInsK) ? formatNum(effInsK, 3) : "—"}`,
  ];

  const floorAreaVal = get(ctx.project, `${floorPath}.area_m2`);
  const floorAdjacent = get(ctx.project, `${floorPath}.adjacent`) ?? {};
  const isFixedFloorTemp = floorAdjacent.temp_mode === "fixed";
  const floorAdjTemp = isFixedFloorTemp ? floorAdjacent.fixed_temp_c : undefined;
  const floorSummaryParts = [];
  if (Number.isFinite(floorAreaVal)) floorSummaryParts.push(`面积 ${formatNum(floorAreaVal, 1)} m²`);
  if (isFixedFloorTemp && Number.isFinite(floorAdjTemp)) floorSummaryParts.push(`${formatNum(floorAdjTemp, 1)} °C`);
  const floorSummaryText = floorSummaryParts.length ? floorSummaryParts.join(" ") : "默认值";

  const wallAdvFocused = Boolean(
    ctx.focusTarget &&
      segmentBase &&
      ctx.focusTarget.startsWith(`${segmentBase}.wall.net_skin.`) &&
      /(skin\.thickness_m|insulation\.conductivity_w_m_k|outer_gap|inner_gap|liner\.thickness_m)/.test(ctx.focusTarget),
  );
  const floorAdvFocused = Boolean(
    ctx.focusTarget &&
      floorPath &&
      ctx.focusTarget.startsWith(`${floorPath}.`) &&
      /(area_m2|adjacent\.temp_mode|adjacent\.fixed_temp_c)$/.test(ctx.focusTarget),
  );

  const boundLoadTotal = boundLoad
    ? (Number(boundLoad.people_count || 0) * Number(boundLoad.per_person_w || 0))
      + Number(boundLoad.equipment_w || 0)
    : null;

  function addBoundInternalLoad() {
    if (!boundZone) return;
    const row = {...makeRow("internal_loads", internalLoads.length), zone_id: boundZone.id};
    ctx.set("model.internal_loads", [...internalLoads, row]);
  }

  return (
    <div className="ad-assembly-root" data-testid="panel-assembly">
      {showDefaults || !segment ? (
        <div className="ad-assembly-defaults">
          <BodySkeletonPanel
            ctx={ctx}
            hideExteriorEnvelope={true}
            onOpenSegment={() => onSelectDefaults?.(false)}
          />
        </div>
      ) : (
        <div className="ad-assembly-grid" data-testid="assembly-3col-inspector">
          {/* Column 1: Position & Area */}
          <section className="ad-assembly-col" aria-label="位置与面积">
            <h4 className="ad-assembly-col-title">位置与面积</h4>

            <div className="ad-assembly-rows">
              <div className="ad-field-inline ad-station-range-inline">
                <span className="ad-field-inline-label">站位范围</span>
                <div className="ad-station-range-pair">
                  <DockField
                    ctx={ctx}
                    cell
                    path={`${segmentBase}.bounds.start_frame_id`}
                    label="起框"
                    options={frames}
                  />
                  <span className="ad-station-range-dash" aria-hidden="true">—</span>
                  <DockField
                    ctx={ctx}
                    cell
                    path={`${segmentBase}.bounds.end_frame_id`}
                    label="止框"
                    options={frames}
                  />
                </div>
              </div>

              <DockField
                ctx={ctx}
                inline
                path={`${segmentBase}.zone_id`}
                label="所属温区"
                options={zoneOptions}
              />

              {boundZoneIndex >= 0 && (
                <DockField
                  ctx={ctx}
                  inline
                  path={`model.zones.${boundZoneIndex}.default_temp_c`}
                  label={ctx.terms?.nonCabin ? "设定区温" : "设定舱温"}
                  unit="°C"
                  min={-273.15}
                />
              )}

              <div className="ad-field-inline ad-assembly-readonly-inline">
                <span className="ad-field-inline-label">本段长度</span>
                <div className="ad-field-inline-ctrl has-unit">
                  <span className="ad-assembly-mono-val">
                    {Number.isFinite(segLengthM) ? formatNum(segLengthM, 3) : "—"}
                  </span>
                  <span className="ad-inline-unit" aria-hidden="true">m</span>
                </div>
              </div>
            </div>

            {/* Area Breakdown Bar (alert chip only when net area is negative) */}
            <div className="ad-closure-box" data-testid="assembly-area-closure">
              <div className="ad-closure-head">
                <strong>本段总面积 {Number.isFinite(grossA) ? `${formatNum(grossA, 2)} m²` : "—"}</strong>
                {netA != null && netA < 0 && (
                  <span className="ad-closure-state is-fail">面积有负值</span>
                )}
              </div>
              <div className="ad-closure-bar" aria-hidden="true">
                <span className="ad-closure-seg is-net" style={{width: `${pctNet}%`}} />
                <span className="ad-closure-seg is-root" style={{width: `${pctRoot}%`}} />
                <span className="ad-closure-seg is-glass" style={{width: `${pctGlass}%`}} />
              </div>
              <div className="ad-closure-legend">
                <span>蒙皮净面积 <b>{Number.isFinite(netA) ? formatNum(netA, 2) : "—"}</b></span>
                <span>框桁占用 <b>{Number.isFinite(rootA) ? formatNum(rootA, 2) : "—"}</b></span>
                <span>窗面积 <b>{Number.isFinite(glassA) ? formatNum(glassA, 2) : "—"}</b></span>
              </div>
            </div>

            <FuselagePartitionSlider ctx={ctx} compact />
          </section>

          {/* Column 2: Wall Stack & Insulation */}
          <section className="ad-assembly-col" aria-label="壁板与隔热层">
            <div className="ad-assembly-col-head">
              <h4 className="ad-assembly-col-title">壁板与隔热层</h4>
              {Number.isFinite(uEstimate) && (
                <AppTooltip label={`估算稳态传热系数 ${uEstimate.toFixed(2)} W/(m² K)`} side="top">
                  <span className="ad-assembly-uval" data-testid="assembly-u-value">
                    传热系数 U≈{uEstimate.toFixed(2)}
                  </span>
                </AppTooltip>
              )}
            </div>

            {netSkinView?.clearance > 0 && (
              <div className="ad-assembly-microstack tc">
                <StackSection preview={netSkinView} />
              </div>
            )}

            <div className="ad-assembly-rows">
              <div className="ad-assembly-override-row">
                <DockField
                  ctx={ctx}
                  inline
                  optional
                  path={`${segmentBase}.wall.net_skin.insulation.thickness_m`}
                  label="隔热层厚度"
                  unit="mm"
                  scale={1000}
                  min={0}
                  placeholder={Number.isFinite(td.insulation_thickness_m) ? `默认 ${formatNum(td.insulation_thickness_m * 1000, 1)}` : "默认"}
                />
                {insOverridden && (
                  <AppTooltip label="恢复全机默认隔热层厚度" side="top">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      className="ad-override-reset-btn"
                      disabled={ctx.busy}
                      onClick={() => ctx.set(`${segmentBase}.wall.net_skin.insulation.thickness_m`, undefined)}
                    >
                      <RotateCcw size={11} aria-hidden="true" />
                      <span>恢复默认</span>
                    </Button>
                  </AppTooltip>
                )}
              </div>

              <AdvancedDisclosure
                title="更多壁板参数"
                summaryChips={wallSummaryChips}
                forceOpen={wallAdvFocused}
                data-testid="assembly-wall-advanced"
              >
                <div className="ad-assembly-rows">
                  <DockField
                    ctx={ctx}
                    inline
                    optional
                    path={`${segmentBase}.wall.net_skin.skin.thickness_m`}
                    label="蒙皮厚度"
                    unit="mm"
                    scale={1000}
                    min={0}
                    placeholder={Number.isFinite(td.skin_thickness_m) ? `默认 ${formatNum(td.skin_thickness_m * 1000, 2)}` : "默认"}
                  />
                  <DockField
                    ctx={ctx}
                    inline
                    optional
                    path={`${segmentBase}.wall.net_skin.insulation.conductivity_w_m_k`}
                    label="隔热导热"
                    unit="W/(m K)"
                    min={0}
                    placeholder={Number.isFinite(td.insulation_conductivity_w_m_k) ? `默认 ${td.insulation_conductivity_w_m_k}` : "默认"}
                  />
                  {ns.outer_gap?.enabled && (ns.outer_gap?.thickness_mode ?? "fixed") === "fixed" && (
                    <DockField
                      ctx={ctx}
                      inline
                      optional
                      path={`${segmentBase}.wall.net_skin.outer_gap.thickness_m`}
                      label="外侧空气夹层"
                      unit="mm"
                      scale={1000}
                      min={0}
                    />
                  )}
                  {ns.inner_gap?.enabled && (ns.inner_gap?.thickness_mode ?? "fixed") === "fixed" && (
                    <DockField
                      ctx={ctx}
                      inline
                      optional
                      path={`${segmentBase}.wall.net_skin.inner_gap.thickness_m`}
                      label="内侧空气夹层"
                      unit="mm"
                      scale={1000}
                      min={0}
                    />
                  )}
                  <DockField
                    ctx={ctx}
                    inline
                    optional
                    path={`${segmentBase}.wall.net_skin.liner.thickness_m`}
                    label="内饰板厚度"
                    unit="mm"
                    scale={1000}
                    min={0}
                    placeholder={Number.isFinite(td.liner_thickness_m) ? `默认 ${formatNum(td.liner_thickness_m * 1000, 1)}` : "默认"}
                  />
                  {onOpenDetailedWall && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="ad-assembly-more-link"
                      onClick={onOpenDetailedWall}
                    >
                      更多壁板与材料设置
                    </Button>
                  )}
                </div>
              </AdvancedDisclosure>
            </div>
          </section>

          {/* Column 3: Windows, Underfloor & Internal Heat Loads */}
          <section className="ad-assembly-col" aria-label="舷窗、地板与内热源">
            <h4 className="ad-assembly-col-title">舷窗、地板与内热源</h4>

            {/* 3a. Windows */}
            <div className="ad-assembly-subblock">
              <div className="ad-assembly-subhead">
                <span>舷窗与风挡</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={ctx.busy}
                  onClick={() => ctx.set(windowsPath, [...windows, makeRow("windows", windows.length)])}
                >
                  <Plus size={11} aria-hidden="true" />
                  <span>新增</span>
                </Button>
              </div>
              {windows.length > 0 ? (
                <Table className="ad-table ad-assembly-mini-table">
                  <TableHeader>
                    <TableRow>
                      <TableHead>名称</TableHead>
                      <TableHead><DockCaption label="面积" unit="m²" /></TableHead>
                      <TableHead><DockCaption label="透射率" /></TableHead>
                      <TableHead className="ad-col-del" />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {windows.map((win, wi) => (
                      <TableRow key={win.id ?? wi} data-path={`${windowsPath}.${wi}`}>
                        <TableCell>
                          <DockField ctx={ctx} cell text path={`${windowsPath}.${wi}.name`} label="窗名称" />
                        </TableCell>
                        <TableCell>
                          <DockField ctx={ctx} cell path={`${windowsPath}.${wi}.area_m2`} label="窗面积" min={0} />
                        </TableCell>
                        <TableCell>
                          <DockField ctx={ctx} cell path={`${windowsPath}.${wi}.transmittance`} label="透射率" min={0} max={1} />
                        </TableCell>
                        <TableCell>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            disabled={ctx.busy}
                            aria-label={`删除窗组 ${wi + 1}`}
                            onClick={() => ctx.set(windowsPath, windows.filter((_, idx) => idx !== wi))}
                          >
                            <Trash2 size={11} aria-hidden="true" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <div className="ad-assembly-empty-inline">本段无窗</div>
              )}
            </div>

            {/* 3b. Underfloor Region */}
            <div className="ad-assembly-subblock">
              <div className="ad-assembly-subhead">
                <span>地板下方区域</span>
                <DockField
                  ctx={ctx}
                  cell
                  toggle
                  path={`${floorPath}.enabled`}
                  label="启用气密地板"
                  disabled={!globalFloorEnabled}
                  fallback={floorEnabled}
                />
              </div>
              {!globalFloorEnabled ? (
                <div className="ad-assembly-empty-inline" data-testid="assembly-floor-disabled">
                  全机气密地板换热已关闭
                </div>
              ) : floorEnabled ? (
                <div className="ad-assembly-rows">
                  <DockField
                    ctx={ctx}
                    inline
                    path={`${segmentBase}.underfloor_feature`}
                    label="下方结构"
                    options={UNDERFLOOR_OPTIONS}
                    fallback={segment.underfloor_feature ?? "none"}
                  />
                  <AdvancedDisclosure
                    title="更多地板参数"
                    summaryText={floorSummaryText}
                    forceOpen={floorAdvFocused}
                    data-testid="assembly-floor-advanced"
                  >
                    <div className="ad-assembly-rows">
                      <DockField
                        ctx={ctx}
                        inline
                        optional
                        path={`${floorPath}.area_m2`}
                        label="地板面积"
                        unit="m²"
                        min={0}
                      />
                      <DockField
                        ctx={ctx}
                        inline
                        path={`${floorPath}.adjacent.temp_mode`}
                        label="边界温度"
                        options={
                          floorAdjacent.kind === "zone"
                            ? [["adjacent", "相邻温区"]]
                            : [["ambient", "环境温度"], ["wingbox", "翼盒温度"], ["fixed", "指定温度"]]
                        }
                      />
                      {isFixedFloorTemp && (
                        <DockField
                          ctx={ctx}
                          inline
                          path={`${floorPath}.adjacent.fixed_temp_c`}
                          label="下邻温度"
                          unit="°C"
                          min={-273.15}
                        />
                      )}
                    </div>
                  </AdvancedDisclosure>
                </div>
              ) : (
                <div className="ad-assembly-empty-inline" data-testid="assembly-floor-disabled">
                  未启用气密地板换热，开启开关后可配置下方结构
                </div>
              )}
            </div>

            {/* 3c. Bound Zone Internal Heat Loads */}
            <div className="ad-assembly-subblock">
              <div className="ad-assembly-subhead">
                <span>内热源 {boundZone ? `(${cleanText(boundZone.name)})` : ""}</span>
                {boundLoadTotal != null ? (
                  <span className="ad-assembly-load-pill">
                    合计 +{formatNum(boundLoadTotal, 1)} W
                  </span>
                ) : boundZone ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={ctx.busy}
                    onClick={addBoundInternalLoad}
                  >
                    <Plus size={11} aria-hidden="true" />
                    <span>配置</span>
                  </Button>
                ) : null}
              </div>
              {boundLoadIndex >= 0 ? (
                <div className="ad-assembly-rows">
                  <DockField
                    ctx={ctx}
                    inline
                    path={`model.internal_loads.${boundLoadIndex}.people_count`}
                    label="人员数"
                    unit="人"
                    min={0}
                  />
                  <DockField
                    ctx={ctx}
                    inline
                    path={`model.internal_loads.${boundLoadIndex}.equipment_w`}
                    label="机载设备"
                    unit="W"
                    min={0}
                  />
                </div>
              ) : (
                <div className="ad-assembly-empty-inline">
                  {boundZone ? "当前温区未配置内热源" : "请先为本段绑定所属温区"}
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
