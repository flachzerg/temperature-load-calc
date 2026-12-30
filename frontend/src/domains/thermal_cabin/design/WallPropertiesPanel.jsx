import React from "react";
import {Copy, Plus, RotateCcw, Trash2, TriangleAlert} from "lucide-react";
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
  WorkflowSelect,
} from "@/design-system/index.js";
import {get, makeRow, rowReferenced, solids} from "../editor/editorModel.js";
import {StackSection} from "../layers/StackSection.jsx";
import {
  AdvancedDisclosure,
  DockCaption,
  DockField,
  DockSection,
  DockSegmentBar,
  cleanText,
  formatNum,
} from "./BodySkeletonPanel.jsx";

const GAP_MODES = [
  ["equivalent_r", "等效热阻"],
  ["fixed", "固定厚度"],
  ["residual", "自动余量"],
];

const EMISSIVITIES = [
  ["emissivity_hot", "热侧发射率", "ε_1"],
  ["emissivity_cold", "冷侧发射率", "ε_2"],
];

const ORIENTATIONS = [
  ["vertical", "竖直"],
  ["horizontal_hot_below", "水平热面在下"],
  ["horizontal_hot_above", "水平热面在上"],
  ["inclined", "倾斜"],
];

const MATERIAL_KINDS = [
  ["metal", "金属"],
  ["insulation", "隔热材料"],
  ["liner", "内饰板"],
  ["felt", "毛毡"],
  ["glass", "透明材料"],
];

/** Remove per-segment solid and emissivity overrides while preserving clearances and gap topology. @param {object} wall @returns {object} */
function stripWallOverrides(wall) {
  const next = structuredClone(wall);
  for (const part of [next.rib, next.net_skin]) {
    if (!part) continue;
    for (const [key] of solids) delete part[key];
    for (const gap of [part.inner_gap, part.outer_gap]) {
      if (gap) {
        delete gap.emissivity_hot;
        delete gap.emissivity_cold;
      }
    }
  }
  return next;
}

/** Shared solid layer thickness (mm) and conductivity controls in compact single-row pairs. @param {object} props */
function SolidLayerGrid({ctx, path}) {
  const isDefaults = path === "model.thermal_defaults";
  return (
    <div className="ad-inline-grid">
      {solids.map(([key, label, sub]) => {
        const prefix = `${path}.${key}${isDefaults ? "_" : "."}`;
        return (
          <React.Fragment key={key}>
            <DockField
              ctx={ctx}
              inline
              path={`${prefix}thickness_m`}
              label={`${label}厚度`}
              symbol={`δ_${sub}`}
              unit="mm"
              scale={1000}
              min={0}
              fallback={ctx.model.thermal_defaults[`${key}_thickness_m`]}
            />
            <DockField
              ctx={ctx}
              inline
              path={`${prefix}conductivity_w_m_k`}
              label={`${label}导热`}
              symbol={`λ_${sub}`}
              unit="W/(m K)"
              min={0}
              fallback={ctx.model.thermal_defaults[`${key}_conductivity_w_m_k`]}
            />
          </React.Fragment>
        );
      })}
    </div>
  );
}

/** Air gap toggle and physical mode inputs. @param {object} props */
function AirGapCard({ctx, path, label, orderHint}) {
  const gap = get(ctx.project, path) ?? {};
  return (
    <div className="ad-gap-card" data-path={path} data-enabled={gap.enabled ? "true" : "false"}>
      <div className="ad-gap-head">
        <DockField
          ctx={ctx}
          path={`${path}.enabled`}
          label={label}
          toggle
          change={(enabled) => ctx.set(path, {thickness_mode: "residual", ...gap, enabled})}
        />
        {orderHint && <span className="ad-muted ad-gap-hint">{orderHint}</span>}
      </div>
      {gap.enabled && (
        <div className="ad-inline-grid ad-inline-grid-tight">
          <DockField ctx={ctx} inline path={`${path}.thickness_mode`} label="气隙模式" options={GAP_MODES} />
          {gap.thickness_mode === "fixed" && (
            <DockField ctx={ctx} inline path={`${path}.thickness_m`} label="气隙厚度" scale={1000} unit="mm" min={0} />
          )}
          {gap.thickness_mode === "equivalent_r" && (
            <DockField ctx={ctx} inline path={`${path}.equivalent_r_m2_k_w`} label="等效热阻" unit="m² K/W" min={0} />
          )}
          {gap.thickness_mode !== "equivalent_r" && EMISSIVITIES.map(([key, emLabel, symbol]) => (
            <DockField
              key={key}
              ctx={ctx}
              inline
              path={`${path}.${key}`}
              label={emLabel}
              symbol={symbol}
              min={0}
              max={1}
              fallback={ctx.model.thermal_defaults[key]}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** 4-item closure ledger bar for one wall region preview. @param {object} props */
function ClosureLedger({view}) {
  if (!view?.clearance) {
    return <div className="ad-empty-note">壁板腔深未填，录入壁板腔深 H 后显示厚度分配</div>;
  }
  const gapTotal = (view.gaps ?? []).reduce((acc, g) => acc + (g.effective ?? 0), 0);
  const items = [
    ["有效隔热层", view.effective],
    ["压缩量", view.compression],
    ["剩余气隙", gapTotal],
    ["未分配余量", view.residual],
  ];
  return (
    <div className="ad-closure-ledger" data-testid="wall-closure-ledger">
      <div className="ad-closure-grid">
        {items.map(([name, val]) => (
          <div key={name} className="ad-closure-item">
            <span className="ad-metric-label">{name}</span>
            <strong className="ad-metric-value">{formatNum(val * 1000, 2)} mm</strong>
          </div>
        ))}
      </div>
      {view.conflict && (
        <div className="ad-conflict-banner" role="status">
          <TriangleAlert size={13} aria-hidden="true" />
          <span>{view.conflict}</span>
        </div>
      )}
    </div>
  );
}

/**
 * Single wall region card (`rib` or `net_skin`) embedding `StackSection.jsx` and strictly ordering
 * air gaps from outer to inner (`外侧空气夹层 -> 内侧空气夹层`).
 */
function WallRegionCard({ctx, rib}) {
  const key = rib ? "rib" : "net_skin";
  const path = `${ctx.segmentBase}.wall.${key}`;
  const localSeg = ctx.local.segments?.[ctx.segmentIndex];
  const fins = localSeg?.fins ?? [];
  const safeFinIdx = Math.min(ctx.finIndex, Math.max(0, fins.length - 1));
  const view = localSeg?.sections?.[key]?.[rib ? safeFinIdx : 0];

  function handleLayerPick(layer) {
    if (layer.id === "fin") {
      const fin = fins[safeFinIdx];
      const fIdx = ctx.model.frame_stations.findIndex((f) => f.id === fin?.id);
      if (fIdx >= 0) {
        ctx.jump("frames", `model.frame_stations.${fIdx}.height_m`);
      } else {
        const sIdx = ctx.segment?.stringers?.findIndex((s) => s.id === fin?.id) ?? -1;
        if (sIdx >= 0) ctx.jump("frames", `${ctx.segmentBase}.stringers.${sIdx}.height_m`);
      }
      return;
    }
    const targetField = layer.id === "insulation" ? "thickness_m" : "thickness_mode";
    ctx.jump("wall", `${path}.${layer.id}.${targetField}`);
  }

  return (
    <div className="ad-wall-region-card" data-region={key} data-path={path}>
      <header className="ad-wall-region-head">
        <strong>{rib ? "隔框与长桁处" : "纯蒙皮处"}</strong>
        <Badge variant="outline" size="sm">
          {view?.clearance ? `H ${formatNum(view.clearance * 1000, 1)} mm` : "腔深未填"}
        </Badge>
      </header>

      <div className="ad-inline-grid ad-inline-grid-tight">
        <DockField ctx={ctx} inline path={`${path}.clearance_m`} label="壁板腔深" symbol="H" scale={1000} unit="mm" min={0} />
        {rib && (
          <div className="ad-field-inline">
            <span className="ad-field-inline-label">参考肋片高度</span>
            <div className="ad-field-inline-ctrl">
              <span className="ad-control-wrap">
                <WorkflowSelect
                  compact
                  aria-label="肋片高度来源"
                  value={String(safeFinIdx)}
                  disabled={!fins.length}
                  options={
                    fins.length
                      ? fins.map((row, i) => [
                          String(i),
                          `${cleanText(row.name || `框 ${row.label}`)} ${row.height_m == null ? "未填" : `${formatNum(row.height_m * 1000, 1)} mm`}`,
                        ])
                      : [["0", "暂无框桁"]]
                  }
                  onChange={(v) => ctx.setFinIndex(Number(v))}
                />
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Physical section diagram (reused StackSection.jsx) */}
      {view?.clearance > 0 && (
        <div className="ad-stack-preview-wrap tc">
          <StackSection preview={view} onLayer={handleLayerPick} />
        </div>
      )}

      {/* 4-item closure metrics strip */}
      <ClosureLedger view={view} />

      {/* Strictly fixed physical order: outer_gap (外侧空气夹层) -> inner_gap (内侧空气夹层) */}
      <div className="ad-gap-stack" data-gap-order="outer-to-inner">
        {!rib && (
          <AirGapCard
            ctx={ctx}
            path={`${path}.outer_gap`}
            label="外侧空气夹层"
            orderHint="外侧（蒙皮与隔热层之间）"
          />
        )}
        <AirGapCard
          ctx={ctx}
          path={`${path}.inner_gap`}
          label="内侧空气夹层"
          orderHint={`内侧（隔热层与${ctx.terms.interior}内饰板之间）`}
        />
      </div>

      {/* Solid layer overrides */}
      <div className="ad-sub-block">
        <span className="ad-sub-heading">本区域单独设置（留空使用全机默认值）</span>
        <SolidLayerGrid ctx={ctx} path={path} />
      </div>
    </div>
  );
}

/**
 * Panel 3: Wall Envelope & Thermal Properties (`WallPropertiesPanel`).
 * Contains shared thermal defaults, material library + Ch.3 transient/radiation properties,
 * dual-column (wide) / segmented (narrow) StackSection wall preview, air gaps in strict
 * outer-to-inner order, bands table, and Ch.3 cavity/outer-surface/ventilation extensions.
 *
 * @param {{ctx: object}} props
 * @returns {React.JSX.Element}
 */
export function WallPropertiesPanel({ctx}) {
  const {project, model, segment, segmentBase, terms, wide} = ctx;
  const defaults = model.thermal_defaults ?? {};
  const velocityMode = defaults.cabin_convection_mode === "velocity";
  const wall = segment?.wall;

  const matExtTarget = /^model\.materials\.\d+\.(density_kg_m3|specific_heat_j_kg_k|emissivity_ir|solar_absorptivity)$/.test(ctx.focusTarget ?? "");
  const bandsTarget = Boolean(ctx.focusTarget?.startsWith(`${segmentBase}.wall.bands`));
  const wallExtTarget = Boolean(
    ctx.focusTarget?.startsWith(`${segmentBase}.wall.`) &&
      /\.(outer_surface|ventilation)\b|\.(cavity_height_m|orientation|tilt_deg)$/.test(ctx.focusTarget),
  );

  return (
    <div className="ad-panel-stack" data-testid="panel-wall">
      {/* 1. Shared Thermal Defaults */}
      <DockSection title="默认壁板材料" path="model.thermal_defaults">
        <SolidLayerGrid ctx={ctx} path="model.thermal_defaults" />
        <div className="ad-inline-grid ad-form-grid-top-rule">
          <DockField
            ctx={ctx}
            inline
            path="model.thermal_defaults.cabin_convection_mode"
            label={terms.convection}
            options={[["direct", "直接指定"], ["velocity", "风速推导"]]}
          />
          <DockField
            ctx={ctx}
            inline
            path="model.thermal_defaults.cabin_h_w_m2_k"
            label={terms.convectionH}
            symbol="h_c"
            unit="W/(m² K)"
            min={0}
            disabled={velocityMode}
          />
          <DockField
            ctx={ctx}
            inline
            path="model.thermal_defaults.cabin_velocity_m_s"
            label="空气流速"
            symbol="v"
            unit="m/s"
            min={0}
            disabled={!velocityMode}
          />
          {EMISSIVITIES.map(([key, label, symbol]) => (
            <DockField key={key} ctx={ctx} inline path={`model.thermal_defaults.${key}`} label={label} symbol={symbol} min={0} max={1} />
          ))}
        </div>
      </DockSection>

      {/* 2. Material Library + Ch.3 Thermal Mass & Radiation */}
      <DockSection
        title="材料库"
        badge={`${model.materials.length} 种`}
        path="model.materials"
        actions={
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={ctx.busy}
            onClick={() => ctx.set("model.materials", [...model.materials, makeRow("materials", model.materials.length)])}
          >
            <Plus size={12} aria-hidden="true" />
            新增材料
          </Button>
        }
      >
        <div className="ad-table-wrap">
          <Table aria-label="材料库表" className="ad-table">
            <TableHeader>
              <TableRow>
                <TableHead className="ad-sticky-left">材料名称</TableHead>
                <TableHead><DockCaption label="导热系数" symbol="λ" unit="W/(m K)" /></TableHead>
                <TableHead>类别</TableHead>
                <TableHead className="ad-sticky-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!model.materials.length && (
                <TableRow>
                  <TableCell colSpan={4} className="ad-table-empty">暂无材料记录</TableCell>
                </TableRow>
              )}
              {model.materials.map((mat, i) => {
                const base = `model.materials.${i}`;
                const blocked = rowReferenced(project, mat);
                return (
                  <TableRow key={mat.id ?? i} data-path={base}>
                    <TableCell className="ad-sticky-left">
                      <DockField ctx={ctx} cell path={`${base}.name`} label="材料名称" text />
                    </TableCell>
                    <TableCell>
                      <DockField ctx={ctx} cell path={`${base}.conductivity_w_m_k`} label="导热系数" min={0} />
                    </TableCell>
                    <TableCell>
                      <DockField ctx={ctx} cell optional path={`${base}.kind`} label="材料类别" options={MATERIAL_KINDS} />
                    </TableCell>
                    <TableCell className="ad-sticky-right">
                      <AppTooltip label={blocked ? "已被隔框引用，无法删除" : "删除材料"} side="top">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          className="ad-delete-btn"
                          disabled={ctx.busy || blocked}
                          aria-label={`删除材料 ${cleanText(mat.name) || i + 1}`}
                          onClick={() => ctx.set("model.materials", model.materials.filter((_, idx) => idx !== i))}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </Button>
                      </AppTooltip>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>

        <AdvancedDisclosure title="材料热容与辐射物性" summaryText="选填" forceOpen={matExtTarget}>
          {model.materials.length ? (
            <div className="ad-table-wrap">
              <Table aria-label="材料热容与辐射物性表" className="ad-table">
                <TableHeader>
                  <TableRow>
                    <TableHead className="ad-sticky-left">材料</TableHead>
                    <TableHead><DockCaption label="密度" symbol="ρ" unit="kg/m³" /></TableHead>
                    <TableHead><DockCaption label="比热容" symbol="c" unit="J/(kg K)" /></TableHead>
                    <TableHead><DockCaption label="红外发射率" symbol="ε" /></TableHead>
                    <TableHead><DockCaption label="太阳吸收率" symbol="α_sw" /></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {model.materials.map((mat, i) => {
                    const base = `model.materials.${i}`;
                    return (
                      <TableRow key={mat.id ?? i} data-path={base}>
                        <TableCell className="ad-sticky-left ad-cell-label">{cleanText(mat.name) || `材料 ${i + 1}`}</TableCell>
                        <TableCell><DockField ctx={ctx} cell optional path={`${base}.density_kg_m3`} label="密度" min={0} /></TableCell>
                        <TableCell><DockField ctx={ctx} cell optional path={`${base}.specific_heat_j_kg_k`} label="比热容" min={0} /></TableCell>
                        <TableCell><DockField ctx={ctx} cell optional path={`${base}.emissivity_ir`} label="红外发射率" min={0} max={1} /></TableCell>
                        <TableCell><DockField ctx={ctx} cell optional path={`${base}.solar_absorptivity`} label="太阳吸收率" min={0} max={1} /></TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          ) : (
            <div className="ad-empty-note">暂无材料</div>
          )}
        </AdvancedDisclosure>
      </DockSection>

      {/* 3. Segment Wall Sections */}
      <DockSegmentBar
        ctx={ctx}
        actions={
          wall && (
            <>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={ctx.busy || model.segments.length < 2}
                onClick={() =>
                  ctx.set(
                    "model.segments",
                    model.segments.map((s) => (s.id === segment.id ? s : {...s, wall: structuredClone(wall)})),
                  )
                }
              >
                <Copy size={12} aria-hidden="true" />
                复制壁面至其他{terms.segment}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={ctx.busy}
                onClick={() => ctx.set(`${segmentBase}.wall`, stripWallOverrides(wall))}
              >
                <RotateCcw size={12} aria-hidden="true" />
                恢复默认值
              </Button>
            </>
          )
        }
      />

      {wall && (
        <>
          <DockSection
            title={`${cleanText(segment.name) || terms.segment} 围护壁面构造`}
            actions={
              !wide && (
                <SegmentedControl
                  size="xs"
                  value={ctx.wallRegion}
                  onValueChange={ctx.setWallRegion}
                  aria-label="壁面区域切换"
                  data-testid="wall-region-switcher"
                  options={[
                    {value: "rib", label: "隔框与长桁处"},
                    {value: "net_skin", label: "纯蒙皮处"},
                  ]}
                />
              )
            }
          >
            {wide ? (
              <div className="ad-wall-dual-grid" data-testid="wall-dual-columns">
                <WallRegionCard ctx={ctx} rib />
                <WallRegionCard ctx={ctx} rib={false} />
              </div>
            ) : (
              <WallRegionCard ctx={ctx} rib={ctx.wallRegion !== "net_skin"} />
            )}
          </DockSection>

          {/* 4. Wall Bands (folded inside modern AdvancedDisclosure) */}
          <div className="ad-disclosure-section-wrap">
            <AdvancedDisclosure
              title="壁面分带参数"
              summaryText={(wall.bands ?? []).length ? `${(wall.bands ?? []).length} 个分带` : "整段统一腔深"}
              forceOpen={bandsTarget}
              path={`${segmentBase}.wall.bands`}
              data-testid="wall-bands-disclosure"
            >
              <div className="ad-disclosure-toolbar">
                <span className="ad-muted">可按周向或区域分别设置壁板腔深</span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={ctx.busy}
                  onClick={() =>
                    ctx.set(`${segmentBase}.wall.bands`, [...(wall.bands ?? []), makeRow("bands", (wall.bands ?? []).length)])
                  }
                >
                  <Plus size={12} aria-hidden="true" />
                  新增分带
                </Button>
              </div>
              <div className="ad-table-wrap">
                <Table aria-label="壁面分带表" className="ad-table">
                  <TableHeader>
                    <TableRow>
                      <TableHead className="ad-sticky-left">分带名称</TableHead>
                      <TableHead>面积占比</TableHead>
                      <TableHead><DockCaption label="分带腔深" symbol="H" unit="mm" /></TableHead>
                      <TableHead className="ad-sticky-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {!(wall.bands ?? []).length && (
                      <TableRow>
                        <TableCell colSpan={4} className="ad-table-empty">暂无分带（整段采用统一腔深）</TableCell>
                      </TableRow>
                    )}
                    {(wall.bands ?? []).map((band, j) => {
                      const base = `${segmentBase}.wall.bands.${j}`;
                      return (
                        <TableRow key={band.id ?? j} data-path={base}>
                          <TableCell className="ad-sticky-left">
                            <DockField ctx={ctx} cell path={`${base}.name`} label="分带名称" text />
                          </TableCell>
                          <TableCell>
                            <DockField ctx={ctx} cell path={`${base}.fraction`} label="分带面积占比" min={0} max={1} />
                          </TableCell>
                          <TableCell>
                            <DockField
                              ctx={ctx}
                              cell
                              optional
                              path={`${base}.clearance_m`}
                              label="分带腔深"
                              scale={1000}
                              min={0}
                              change={(v) => {
                                const next = {...band, clearance_m: v};
                                if (v == null) delete next.clearance_m;
                                ctx.set(base, next);
                              }}
                            />
                          </TableCell>
                          <TableCell className="ad-sticky-right">
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              className="ad-delete-btn"
                              disabled={ctx.busy}
                              aria-label={`删除分带 ${cleanText(band.name) || j + 1}`}
                              onClick={() =>
                                ctx.set(`${segmentBase}.wall.bands`, (wall.bands ?? []).filter((_, idx) => idx !== j))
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
            </AdvancedDisclosure>
          </div>

          {/* 5. Air Cavities / Outer Surface / Forced Ventilation */}
          <div className="ad-disclosure-section-wrap">
            <AdvancedDisclosure
              title="空气夹层与强迫通风"
              summaryText="腔高、外表面辐射与通风夹层"
              forceOpen={wallExtTarget}
              path={`${segmentBase}.wall`}
            >
              <div className="ad-panel-stack ad-panel-stack-tight">
                {[
                  ["net_skin.outer_gap", "纯蒙皮外侧空气夹层"],
                  ["net_skin.inner_gap", "纯蒙皮内侧空气夹层"],
                  ["rib.inner_gap", "隔框与长桁处内侧空气夹层"],
                ].map(([sub, label]) => {
                  const gapPath = `${segmentBase}.wall.${sub}`;
                  return (
                    <div key={gapPath} className="ad-sub-block" role="group" aria-label={label}>
                      <span className="ad-sub-heading">{label}</span>
                      <div className="ad-inline-grid ad-inline-grid-tight">
                        <DockField ctx={ctx} inline optional path={`${gapPath}.cavity_height_m`} label="腔高" symbol="h" unit="m" min={0} />
                        <DockField ctx={ctx} inline optional path={`${gapPath}.orientation`} label="安装方向" options={ORIENTATIONS} />
                        <DockField ctx={ctx} inline optional path={`${gapPath}.tilt_deg`} label="倾角" symbol="θ" unit="°" min={0} max={180} />
                      </div>
                    </div>
                  );
                })}

                <div className="ad-sub-block" data-path={`${segmentBase}.wall.outer_surface`}>
                  <span className="ad-sub-heading">蒙皮外表面光学与换热边界</span>
                  <div className="ad-inline-grid ad-inline-grid-tight">
                    <DockField ctx={ctx} inline optional path={`${segmentBase}.wall.outer_surface.emissivity_ir`} label="外表面发射率" symbol="ε_o" min={0} max={1} />
                    <DockField ctx={ctx} inline optional path={`${segmentBase}.wall.outer_surface.solar_absorptivity`} label="太阳吸收率" symbol="α_sw" min={0} max={1} />
                    <DockField ctx={ctx} inline optional path={`${segmentBase}.wall.outer_surface.characteristic_length_x_m`} label="特征长度" symbol="x" unit="m" min={0} />
                    <DockField ctx={ctx} inline optional path={`${segmentBase}.wall.outer_surface.projected_area_ratio`} label="投影面积比" symbol={"\\frac{A_p}{A}"} min={0} max={1} />
                  </div>
                </div>

                <div className="ad-sub-block" data-path={`${segmentBase}.wall.ventilation`}>
                  <span className="ad-sub-heading">强迫通风夹层</span>
                  <div className="ad-inline-grid ad-inline-grid-tight">
                    <DockField ctx={ctx} inline optional path={`${segmentBase}.wall.ventilation.channel_width_m`} label="通道宽" symbol="l" unit="m" min={0} />
                    <DockField ctx={ctx} inline optional path={`${segmentBase}.wall.ventilation.flow_length_m`} label="流程长" symbol="b" unit="m" min={0} />
                    <DockField ctx={ctx} inline optional path={`${segmentBase}.wall.ventilation.rib_fin_height_m`} label="肋高" symbol="L" unit="m" min={0} />
                    <DockField
                      ctx={ctx}
                      inline
                      optional
                      path={`${segmentBase}.wall.ventilation.flow_direction`}
                      label="流向"
                      options={[["exhaust", "排气"], ["supply", "逆向送风"]]}
                    />
                  </div>
                </div>
              </div>
            </AdvancedDisclosure>
          </div>
        </>
      )}
    </div>
  );
}
