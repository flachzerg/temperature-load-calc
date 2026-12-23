import React, {useMemo, useState} from "react";
import {ChevronLeft, ChevronRight, Layers, PanelsLeftBottom, Plus, SeparatorVertical, Sparkles} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Popover, PopoverContent, PopoverTrigger} from "@/components/ui/popover";
import {Switch} from "@/components/ui/switch";
import {TnoLineCard, TnoSegmentedMeter, TnoSlotGrid, TnoStepControl} from "../../../workbench/production";
import {formatValue, formatWatts} from "../../../workflow/values";
import {parsePath, readPath} from "../../../workflow/parameterDiff";
import {floorActive, fmt, geometry, nextId} from "../geometry/model";
import {floorDesign} from "../layers/floors";
import {previewStack} from "../layers/preview";
import {saveWall, wallRows} from "../layers/walls";

/** Format a signed thermal load without middle dots (formatWatts already includes sign). @param {number|null|undefined} value */
function signedWatts(value) {
  return Number.isFinite(value) ? formatWatts(value) : "—";
}

/** Sum only finite readings, returning null when every term is absent/uncomputed. @param {...(number|null|undefined)} values */
function sumFinite(...values) {
  let has = false;
  let total = 0;
  for (const val of values) {
    if (Number.isFinite(val)) { has = true; total += val; }
  }
  return has ? total : null;
}

/** Distinguish true parametric v3 cabin models from v3 wrappers carrying the historical handoff profile. @param {object} project */
function isParametricThermal(project) {
  if (!project) return false;
  if (project.physics_profile === "parametric_cabin_v1") return true;
  if (project.physics_profile === "handoff_20261220_v1") return false;
  return project.schema_version === 3 && !!project.model && !project.aircraft;
}

/** Merge sparse v2 aircraft table overrides with parameter_catalog defaults. @param {object} project @param {object} catalog @param {string} tableName */
function resolveV2TableRows(project, catalog, tableName) {
  const schema = catalog?.parameter_catalog?.table_schemas?.[tableName];
  const raw = project?.aircraft?.[tableName];
  if (schema?.rows?.length) {
    const keyField = schema.key || "id";
    return schema.rows.map(row => {
      const id = row[keyField];
      const itemMap = {};
      for (const item of row.items || []) {
        const field = item.binding?.field || item.column;
        const val = item.path ? readPath(project, parsePath(item.path)) : undefined;
        itemMap[field] = val ?? item.default ?? item.value;
      }
      return {id, name: row.label || row.name || id, ...itemMap};
    });
  }
  return Array.isArray(raw) ? raw : [];
}

/** Resolve v2 bulkhead summaries from parameter_catalog scalars/tables plus sparse aircraft overrides. @param {object} project @param {object} catalog */
function resolveV2Bulkheads(project, catalog) {
  const map = new Map();
  for (const item of catalog?.parameter_catalog?.scalar_items || []) {
    if (item.group !== "bulkheads" || !item.id?.startsWith("bulkheads.")) continue;
    const [, key, field] = item.id.split(".");
    if (!key) continue;
    if (!map.has(key)) map.set(key, {id: key});
    const val = item.path ? readPath(project, parsePath(item.path)) : undefined;
    map.get(key)[field] = val ?? item.default ?? item.value;
  }
  if (!map.size && project?.aircraft?.bulkheads && typeof project.aircraft.bulkheads === "object") {
    for (const [key, entry] of Object.entries(project.aircraft.bulkheads)) {
      map.set(key, {id: key, ...entry});
    }
  }
  return [...map.values()];
}

/** Compact CAD wall cross-section wireframe reflecting actual layer proportions. @param {object} props */
function WallCrossSectionSvg({layers = []}) {
  const active = layers.filter(item => item.effective > 0 || item.kind === "equivalent_resistance");
  const total = active.reduce((sum, item) => sum + (item.effective || 0.008), 0) || 0.06;
  let cursor = 14;
  const usable = 66;
  return <svg className="tno-cad-mini" viewBox="0 0 96 64" aria-hidden="true">
    <line x1="8" y1="6" x2="88" y2="6" stroke="#28d7b844" strokeWidth="0.8" strokeDasharray="3 2"/>
    <line x1="8" y1="58" x2="88" y2="58" stroke="#28d7b844" strokeWidth="0.8" strokeDasharray="3 2"/>
    {active.length ? active.map((layer, index) => {
      const share = (layer.effective || 0.008) / total;
      const w = Math.max(5, share * usable);
      const x = cursor;
      cursor += w;
      const isGap = layer.kind === "air_gap" || layer.kind === "equivalent_resistance";
      const isSoft = layer.soft || /insulation|绝热|隔热/i.test(layer.name || "");
      return <g key={layer.id || index}>
        <rect x={x} y="11" width={Math.min(w, 86 - x)} height="42"
          fill={isGap ? "none" : isSoft ? "#28d7b824" : "#9ceee230"}
          stroke={isGap ? "#38bdf888" : isSoft ? "#28d7b8" : "#9ceee2"}
          strokeWidth={isSoft ? "1.1" : "0.9"}
          strokeDasharray={isGap ? "2 2" : undefined}/>
        {isSoft && w >= 10 && <path d={`M${x + 2} 18 L${x + w - 2} 28 M${x + 2} 30 L${x + w - 2} 40 M${x + 2} 42 L${x + w - 2} 50`}
          stroke="#28d7b888" strokeWidth="0.75"/>}
      </g>;
    }) : <>
      <rect x="14" y="11" width="7" height="42" fill="#9ceee230" stroke="#9ceee2" strokeWidth="1"/>
      <rect x="23" y="11" width="12" height="42" fill="none" stroke="#38bdf888" strokeWidth="0.9" strokeDasharray="2 2"/>
      <rect x="37" y="11" width="28" height="42" fill="#28d7b826" stroke="#28d7b8" strokeWidth="1.1"/>
      <path d="M40 17 L62 27 M40 29 L62 39 M40 41 L62 50" stroke="#28d7b888" strokeWidth="0.8"/>
      <rect x="67" y="11" width="10" height="42" fill="none" stroke="#38bdf888" strokeWidth="0.9" strokeDasharray="2 2"/>
      <rect x="79" y="11" width="5" height="42" fill="#9ceee230" stroke="#9ceee2" strokeWidth="1"/>
    </>}
  </svg>;
}

/** Compact CAD I-beam floor & bulkhead wireframe. @param {object} props */
function FloorBulkheadSvg({active = true}) {
  return <svg className="tno-cad-mini" viewBox="0 0 96 64" aria-hidden="true" opacity={active ? 1 : 0.45}>
    <path d="M12 18 L84 18 M12 22 L84 22" stroke="#9ceee2" strokeWidth="1.3"/>
    <path d="M12 46 L84 46" stroke="#38bdf8aa" strokeWidth="1.1" strokeDasharray="3 2"/>
    {[24, 48, 72].map(x => <g key={x}>
      <path d={`M${x - 7} 22 H${x + 7} M${x} 22 V46 M${x - 7} 46 H${x + 7}`} stroke="#28d7b8" strokeWidth="1.4" fill="none"/>
    </g>)}
    <rect x="31" y="25" width="10" height="18" fill="#28d7b81e" stroke="#28d7b877" strokeWidth="0.8"/>
    <rect x="55" y="25" width="10" height="18" fill="#28d7b81e" stroke="#28d7b877" strokeWidth="0.8"/>
  </svg>;
}

/** Compact CAD glazing & solar ray wireframe. */
function GlazingSolarSvg() {
  return <svg className="tno-cad-mini" viewBox="0 0 96 64" aria-hidden="true">
    <path d="M14 42 L26 20 H50 L44 42 Z" fill="#38bdf822" stroke="#9ceee2" strokeWidth="1.2"/>
    <path d="M22 26 L34 26 M20 34 L38 34" stroke="#28d7b866" strokeWidth="0.8"/>
    <rect x="58" y="20" width="14" height="22" rx="6" fill="#38bdf822" stroke="#9ceee2" strokeWidth="1.2"/>
    <rect x="76" y="20" width="12" height="22" rx="5" fill="#38bdf814" stroke="#28d7b8aa" strokeWidth="1"/>
    <path d="M18 10 L32 18 M36 8 L48 18 M54 9 L64 18" stroke="#fbbf24" strokeWidth="1.1" strokeDasharray="3 2"/>
  </svg>;
}

/** Compact CAD internal loads (occupants & avionics rack) wireframe. @param {object} props */
function InternalLoadSvg({equipmentOn = true}) {
  return <svg className="tno-cad-mini" viewBox="0 0 96 64" aria-hidden="true">
    <circle cx="28" cy="20" r="5" fill="none" stroke="#9ceee2" strokeWidth="1.2"/>
    <path d="M18 46 V34 C18 29 22 27 28 27 C34 27 38 29 38 34 V46" fill="none" stroke="#9ceee2" strokeWidth="1.2"/>
    <rect x="52" y="14" width="30" height="36" rx="2" fill="#28d7b814" stroke={equipmentOn ? "#28d7b8" : "#64748b"}
      strokeWidth="1.2" strokeDasharray={equipmentOn ? undefined : "3 2"}/>
    <path d="M57 22 H77 M57 29 H77 M57 36 H77" stroke={equipmentOn ? "#9ceee2" : "#64748b"} strokeWidth="1"/>
    <circle cx="75" cy="43" r="2.2" fill={equipmentOn ? "#34d399" : "#64748b"}/>
  </svg>;
}

/** Render historical v2 (or v3-wrapped handoff) aircraft production lines. @param {object} props */
function HistoricalThermalLines({project, catalog, current, stale, busy, blueprint, onCommitProject, onSelectNode, onHoverPart}) {
  const containerKey = project.model && !project.aircraft ? "model" : "aircraft";
  const aircraft = project[containerKey] || {};
  const workflow = project.workflow || {nodes: []};
  const segments = aircraft.segments || [];
  const frames = aircraft.frames || [];
  const frameCount = frames.length || (aircraft.frame_range ? aircraft.frame_range.last - aircraft.frame_range.first + 1 : 23);
  const rawSources = current?.sankey?.sources || [];
  const sources = new Map(rawSources.map(row => [row.id, row.total_w]));

  const insM = aircraft.insulation?.nominal_thickness_m ?? 0.0508;
  const insMm = Number((insM * 1000).toFixed(2));
  const insLambda = aircraft.insulation?.conductivity_w_m_k ?? 0.038;
  const skinHeat = sources.get("skin_band");
  const ribHeat = sources.get("frame_stringer");
  const wallHeat = sumFinite(skinHeat, ribHeat);

  const floorHeat = sources.get("floor");
  const endwallHeat = sources.get("endwall");
  const bulkheadRows = useMemo(() => resolveV2Bulkheads(project, catalog), [project, catalog]);

  const condRows = useMemo(() => resolveV2TableRows(project, catalog, "glazing_conduction"), [project, catalog]);
  const optRows = useMemo(() => resolveV2TableRows(project, catalog, "glazing_optical"), [project, catalog]);
  const windshieldCond = condRows.find(row => row.id === "windshield");
  const windshieldCount = windshieldCond?.count ?? optRows.find(row => row.id === "windshield")?.count ?? 2;
  const totalPanes = condRows.reduce((sum, row) => sum + (Number(row.count) || 0), 0);
  const glazingHeat = sources.get("glazing");
  const solarHeat = sources.get("solar");

  const equipNodes = workflow.nodes.filter(node => node.type === "loads.equipment");
  const equipNode = equipNodes[0];
  const equipmentEnabled = equipNodes.length > 0 && equipNodes.some(node => node.enabled !== false);
  const personnelHeat = sources.get("personnel");
  const equipSourceTotal = sumFinite(...rawSources.filter(row => row.category === "equipment").map(row => row.total_w));
  const equipmentHeat = Number.isFinite(current?.equipment_applied_w) ? current.equipment_applied_w : equipSourceTotal;

  const nodeIdByType = type => workflow.nodes.find(node => node.type === type)?.id || "";

  /** Commit updated nominal insulation thickness in metres to the active container. @param {number} nextMm */
  function setInsulationMm(nextMm) {
    if (!Number.isFinite(nextMm) || nextMm <= 0) return;
    const nextM = Number((nextMm / 1000).toFixed(6));
    onCommitProject({
      ...project,
      [containerKey]: {...aircraft, insulation: {...aircraft.insulation, nominal_thickness_m: nextM}},
    });
  }

  /** Commit windshield count synchronously across sparse conduction and optical glazing tables. @param {number} nextCount */
  function setWindshieldCount(nextCount) {
    if (!Number.isFinite(nextCount) || nextCount < 0) return;
    const count = Math.round(nextCount);
    const upsert = rawList => {
      const list = Array.isArray(rawList) ? rawList : [];
      return list.some(row => row.id === "windshield")
        ? list.map(row => row.id === "windshield" ? {...row, count} : row)
        : [...list, {id: "windshield", count}];
    };
    onCommitProject({
      ...project,
      [containerKey]: {
        ...aircraft,
        glazing_conduction: upsert(aircraft.glazing_conduction),
        glazing_optical: upsert(aircraft.glazing_optical),
      },
    });
  }

  /** Toggle all workflow equipment load branches cleanly. @param {boolean} enabled */
  function toggleEquipment(enabled) {
    if (!equipNodes.length) return;
    const ids = new Set(equipNodes.map(node => node.id));
    onCommitProject({
      ...project,
      workflow: {
        ...workflow,
        nodes: workflow.nodes.map(node => ids.has(node.id) ? {...node, enabled} : node),
      },
    });
  }

  const line1Breakdown = {
    title: "整机座舱热平衡",
    headline: signedWatts(current?.total_w),
    headlineTone: current?.total_w >= 0 ? "amber" : "cyan",
    subtitle: `${frameCount} 框 / ${segments.length} 舱段${stale ? " / 上次计算" : ""}`,
    rows: [
      {label: "驾驶舱汇总", value: signedWatts(current?.cockpit_w), tone: "amber"},
      {label: "客舱汇总", value: signedWatts(current?.cabin_w), tone: "cyan"},
      {label: "等效 UA", value: Number.isFinite(current?.ua_total_w_k) ? formatValue(current.ua_total_w_k, 2) + " W/K" : "—", tone: "emerald"},
      ...(current?.segments || []).map(seg => ({
        label: seg.segment_id + " 段结构传热",
        value: signedWatts(seg.structural_w),
        tone: seg.structural_w >= 0 ? "neutral" : "cyan",
      })),
    ],
  };

  const rIns = insLambda > 0 ? insM / insLambda : null;
  const line2Breakdown = {
    title: "外壁隔热与框桁传热",
    headline: `${insMm} mm`,
    headlineTone: "emerald",
    subtitle: `名义隔热棉 λ = ${formatValue(insLambda, 3)} W/(m K)`,
    rows: [
      {label: "隔热层导热热阻", value: rIns != null ? `+${formatValue(rIns, 3)} m² K/W` : "—", tone: "emerald"},
      {label: "净蒙皮带传热", value: signedWatts(skinHeat), tone: skinHeat >= 0 ? "amber" : "cyan"},
      {label: "框桁肋片传热", value: signedWatts(ribHeat), tone: ribHeat >= 0 ? "amber" : "cyan"},
    ],
    footer: {label: "壁面传热合计", value: signedWatts(wallHeat), tone: "amber"},
  };

  const line3Breakdown = {
    title: "气密地板与端隔板",
    headline: signedWatts(sumFinite(floorHeat, endwallHeat)),
    headlineTone: "cyan",
    subtitle: `${bulkheadRows.length} 端隔板 / 双空腔地板`,
    rows: [
      {label: "气密地板传热", value: signedWatts(floorHeat), tone: "emerald"},
      {label: "前后端隔板传热", value: signedWatts(endwallHeat), tone: "cyan"},
      ...bulkheadRows.map(row => ({
        label: `${row.id} 隔板面积`,
        value: row.area_m2 != null ? `${formatValue(row.area_m2, 2)} m²` : "—",
        tone: "neutral",
      })),
    ],
  };

  const line4Breakdown = {
    title: "透明面导热与太阳辐射",
    headline: `${totalPanes} 片`,
    headlineTone: "amber",
    subtitle: `风挡 ${windshieldCount} 片 / 舷窗与观察窗`,
    rows: [
      {label: "透明面导热", value: signedWatts(glazingHeat), tone: "cyan"},
      {label: "太阳透射辐射", value: signedWatts(solarHeat), tone: "amber"},
      ...condRows.map(row => ({
        label: row.name || row.id,
        value: `${row.count} 片 / ${formatValue(row.area_m2, 3)} m²`,
        tone: "neutral",
      })),
    ],
    footer: {label: "透明面总热流", value: signedWatts(sumFinite(glazingHeat, solarHeat)), tone: "amber"},
  };

  const line5Breakdown = {
    title: "内部显热负荷",
    headline: signedWatts(sumFinite(personnelHeat, equipmentEnabled ? equipmentHeat : null)),
    headlineTone: equipmentEnabled ? "emerald" : "neutral",
    subtitle: equipmentEnabled
      ? `人员 + 设备舱 (${equipNodes.length} 节点)`
      : `设备舱已旁路 (${equipNodes.length} 节点)`,
    rows: [
      {label: "乘员显热", value: signedWatts(personnelHeat), tone: "emerald"},
      {label: "电子设备散热", value: equipmentEnabled ? signedWatts(equipmentHeat) : "已旁路", tone: equipmentEnabled ? "amber" : "neutral"},
    ],
  };

  return <div className="tno-lines-stack" data-testid="thermal-production-lines" data-schema-version="2">
    <TnoLineCard index="01" testId="airframe" title="机身站位与舱段" badge={`${frameCount} 框`}
      fullVisual breakdown={line1Breakdown} visual={blueprint && <div className="left-rail-blueprint tno-blueprint-host">{blueprint}</div>}/>
    <TnoLineCard index="02" testId="wall-stack" title="壁面层栈与净空" badge={`${insMm} mm`}
      breakdown={line2Breakdown}
      onClick={() => onSelectNode?.(nodeIdByType("structure.skin_band"))}
      onMouseEnter={() => onHoverPart?.({source: "blueprint", part: "skin", nodeId: nodeIdByType("structure.skin_band")})}
      onMouseLeave={() => onHoverPart?.(null)}
      visual={<WallCrossSectionSvg/>}
      controls={<div className="tno-control-stack">
        <TnoSlotGrid total={15} active={Math.min(15, Math.max(1, Math.round(insMm / 6)))} tone="cyan" label="隔热层厚度格栅"/>
        <TnoSegmentedMeter ratio={Math.min(1, insMm / 80)} total={10} tone="emerald" label="隔热厚度比例"/>
        <TnoStepControl testId="wall-insulation" label="隔热棉名义厚度" value={insMm} unit="mm"
          step={1} multipliers={[1, 5]} min={1} max={2000} precision={1} disabled={busy} onChange={setInsulationMm}/>
      </div>}/>
    <TnoLineCard index="03" testId="floor-bulkhead" title="气密地板与端隔板" badge={`${bulkheadRows.length} 隔板`}
      breakdown={line3Breakdown}
      onClick={() => onSelectNode?.(nodeIdByType("floor.solve"))}
      onMouseEnter={() => onHoverPart?.({source: "blueprint", part: "floor", nodeId: nodeIdByType("floor.solve")})}
      onMouseLeave={() => onHoverPart?.(null)}
      visual={<FloorBulkheadSvg active/>}
      controls={<div className="tno-control-stack">
        <TnoSegmentedMeter total={4} activeCount={Math.min(4, bulkheadRows.length + 1)} tone="emerald" label="地板与隔板激活通道"/>
        <div className="tno-inline-metric"><span>地板</span><b>{signedWatts(floorHeat)}</b></div>
        <div className="tno-inline-metric"><span>隔板</span><b>{signedWatts(endwallHeat)}</b></div>
      </div>}/>
    <TnoLineCard index="04" testId="glazing-solar" title="透明面与太阳辐射" badge={`${totalPanes} 片`}
      breakdown={line4Breakdown}
      onClick={() => onSelectNode?.(nodeIdByType("glazing.solve"), "solar_heat")}
      onMouseEnter={() => onHoverPart?.({source: "blueprint", part: "glazing-cockpit", nodeId: nodeIdByType("glazing.solve")})}
      onMouseLeave={() => onHoverPart?.(null)}
      visual={<GlazingSolarSvg/>}
      controls={<div className="tno-control-stack">
        <TnoSlotGrid total={15} active={Math.min(15, totalPanes)} tone="amber" label="透明面片数矩阵"/>
        <TnoStepControl testId="glazing-windshield" label="风挡数量" value={windshieldCount} unit="片"
          step={1} multipliers={[1, 5]} min={0} max={10000} precision={0} disabled={busy} onChange={setWindshieldCount}/>
      </div>}/>
    <TnoLineCard index="05" testId="internal-loads" title="人员与电子设备" badge={equipmentEnabled ? "启用" : "旁路"}
      badgeTone={equipmentEnabled ? "emerald" : "amber"}
      breakdown={line5Breakdown}
      onClick={() => onSelectNode?.(equipNode?.id || nodeIdByType("loads.personnel"))}
      onMouseEnter={() => onHoverPart?.({source: "blueprint", part: "equipment", nodeId: equipNode?.id})}
      onMouseLeave={() => onHoverPart?.(null)}
      visual={<InternalLoadSvg equipmentOn={equipmentEnabled}/>}
      controls={<div className="tno-control-stack">
        <div className="tno-switch-row" onClick={event => event.stopPropagation()}>
          <span>设备舱负荷</span>
          <Switch size="sm" aria-label="电子设备负荷开关" checked={equipmentEnabled} disabled={busy || !equipNode}
            onCheckedChange={toggleEquipment}/>
        </div>
        <TnoSegmentedMeter total={8} activeCount={equipmentEnabled ? 8 : 4} tone={equipmentEnabled ? "emerald" : "amber"} label="内热源激活状态"/>
      </div>}/>
  </div>;
}

/** Render parametric v3 cabin production lines synced directly with geometry, wall stack & floor helpers. @param {object} props */
function ParametricThermalLines({project, resolved, current, stale, busy, blueprint, onCommitProject, onNavigateEditor}) {
  const [addOpen, setAddOpen] = useState(false);
  const [stackIndex, setStackIndex] = useState(0);
  const model = project.model || {};
  const geo = useMemo(() => geometry(model, resolved), [model, resolved]);
  const rows = useMemo(() => wallRows(model), [model]);
  const skinRows = useMemo(() => {
    const bound = rows.filter(item => !item.rib && !item.draft && item.stack.id === item.binding);
    const list = bound.length ? bound : rows.filter(item => !item.rib);
    return list.length ? list : rows;
  }, [rows]);
  const activeWallRow = skinRows[stackIndex % Math.max(1, skinRows.length)] ?? skinRows[0];
  const sharedCount = activeWallRow
    ? (model.segments || []).filter(seg => seg.layer_stack_id === activeWallRow.stack.id).length : 0;
  const wallPreview = useMemo(() => activeWallRow ? previewStack(activeWallRow.stack, activeWallRow.height) : null, [activeWallRow]);

  const layers = activeWallRow?.stack?.layers || [];
  const enabledLayer = layer => layer.enabled !== false;
  const compIndex = layers.findIndex(layer => enabledLayer(layer) && (layer.thickness_mode === "compressible" || layer.metadata?.compressible));
  const namedInsIndex = layers.findIndex(layer => enabledLayer(layer) && (layer.kind ?? "solid") === "solid" && /insulation|绝热|隔热/i.test(layer.name || ""));
  const solidIndex = layers.findIndex(layer => enabledLayer(layer) && (layer.kind ?? "solid") === "solid");
  const targetLayerIndex = compIndex >= 0 ? compIndex : namedInsIndex >= 0 ? namedInsIndex : solidIndex;
  const targetLayer = targetLayerIndex >= 0 ? layers[targetLayerIndex] : null;
  const insMm = targetLayer ? Number(((targetLayer.thickness_m ?? 0) * 1000).toFixed(2)) : 0;

  const floors = model.floors || [];
  const globalFloorEnabled = model.project_floor_enabled !== false;
  const activeFloors = floors.filter(item => floorActive(model, item));
  const bulkheads = model.bulkheads || [];
  const windows = model.windows || [];
  const primaryWindow = windows[0];
  const totalPanes = windows.reduce((sum, item) => sum + (Number(item.count) || 0), 0);
  const stringerRuns = model.stringer_runs || [];
  const floorEligibleSegments = (model.segments || []).filter(seg => seg.floor_enabled !== false);
  const canAddSegment = (model.frames?.length ?? 0) >= 2 && (model.zones?.length ?? 0) >= 1;
  const canAddBulkhead = (model.frames?.length ?? 0) >= 1 && (model.zones?.length ?? 0) >= 1;
  const canAddWindow = (model.segments?.length ?? 0) >= 1;
  const canAddFloor = floorEligibleSegments.length >= 1;
  const canAddAny = canAddSegment || canAddBulkhead || canAddWindow || canAddFloor;

  const totalGross = geo.segments.reduce((sum, seg) => sum + (seg.gross || 0), 0);
  const totalNet = geo.segments.reduce((sum, seg) => sum + (seg.net || 0), 0);
  const segPowers = current?.final_totals?.by_segment || {};

  /** Commit model patch via the workbench's undoable commitProject pipeline. @param {object} nextModel */
  function commitModel(nextModel) {
    onCommitProject({...project, model: nextModel});
  }

  /** Adjust active wall stack insulation thickness (mm). @param {number} nextMm */
  function setWallInsulationMm(nextMm) {
    if (!activeWallRow || targetLayerIndex < 0 || !Number.isFinite(nextMm) || nextMm <= 0) return;
    const thickness_m = Number((nextMm / 1000).toFixed(6));
    const nextLayers = layers.with(targetLayerIndex, {...layers[targetLayerIndex], thickness_m});
    commitModel(saveWall(model, activeWallRow, {...activeWallRow.stack, layers: nextLayers}, false));
  }

  /** Adjust primary window pane count. @param {number} nextCount */
  function setPrimaryWindowCount(nextCount) {
    if (!primaryWindow || !Number.isFinite(nextCount) || nextCount < 0) return;
    const count = Math.round(nextCount);
    commitModel({
      ...model,
      windows: windows.map(item => item.id === primaryWindow.id ? {...item, count} : item),
    });
  }

  /** Quick-add a backend-schema-valid structural entity matching GeometryEditor / FloorEditor defaults. @param {"segment"|"bulkhead"|"window"|"floor"} kind */
  function quickAddEntity(kind) {
    setAddOpen(false);
    const orderedFrames = geo.frames;
    const zones = model.zones || [];
    const firstSeg = model.segments?.[0];
    if (kind === "segment" && canAddSegment) {
      const segments = model.segments || [];
      const id = nextId(segments, "segments");
      const item = {
        id,
        name: `舱段 ${segments.length + 1}`,
        start_frame_id: orderedFrames[0].id,
        end_frame_id: orderedFrames.at(-1).id,
        zone_id: zones[0].id,
        area_mode: "gross",
      };
      commitModel({...model, segments: [...segments, item]});
      onNavigateEditor?.("geometry");
    } else if (kind === "bulkhead" && canAddBulkhead) {
      const id = nextId(bulkheads, "bulkheads");
      const item = {
        id,
        name: `隔板 ${bulkheads.length + 1}`,
        frame_id: orderedFrames.at(-1).id,
        left_zone_id: zones[0].id,
        kind: "exterior",
        area_m2: 0,
        emissivity: 0.5,
      };
      commitModel({...model, bulkheads: [...bulkheads, item]});
      onNavigateEditor?.("geometry");
    } else if (kind === "window" && canAddWindow) {
      const id = nextId(windows, "windows");
      const item = {
        id,
        name: `透明面 ${windows.length + 1}`,
        segment_id: firstSeg.id,
        count: 1,
        area_m2: 0,
        transmittance: 0,
        emissivity: 0.5,
      };
      commitModel({...model, windows: [...windows, item]});
      onNavigateEditor?.("geometry");
    } else if (kind === "floor" && canAddFloor) {
      const floorSeg = floorEligibleSegments[0];
      const id = nextId(floors, "floor");
      const item = {
        id,
        name: `${floorSeg.name || floorSeg.id} 地板 ${floors.length + 1}`,
        segment_id: floorSeg.id,
        area_m2: 0,
        model: "double_cavity_fin_v1",
        segment_floor_enabled: true,
        branch_enabled: true,
        project_floor_enabled: true,
        insulation_m: 0.0508,
        insulation_conductivity_w_m_k: 0.038,
        carpet_enabled: false,
        carpet_thickness_m: 0.006,
        carpet_conductivity_w_m_k: 0.043,
      };
      commitModel({...model, floors: [...floors, item]});
      onNavigateEditor?.("floor");
    }
  }

  const clearanceMm = wallPreview ? Number((wallPreview.clearance * 1000).toFixed(1)) : 0;
  const usedMm = wallPreview ? Number((wallPreview.used * 1000).toFixed(1)) : 0;
  const fillRatio = clearanceMm > 0 ? Math.min(1, usedMm / clearanceMm) : 0;
  const fillPct = clearanceMm > 0 ? Math.round((usedMm / clearanceMm) * 100) : 0;

  const line1Breakdown = {
    title: "参数化机身站位与热平衡",
    headline: signedWatts(current?.total_w),
    headlineTone: current?.total_w >= 0 ? "amber" : "cyan",
    subtitle: `${geo.frames.length} 框 / ${fmt(geo.length, 2)} m / ${(model.zones || []).length} 温区${stale ? " / 上次计算" : ""}`,
    rows: [
      {label: "净蒙皮面积", value: `${fmt(totalNet, 2)} m²`, tone: "cyan"},
      {label: "净面积占比", value: totalGross > 0 ? `${fmt((totalNet / totalGross) * 100, 1)}%` : "—", tone: "emerald"},
      ...geo.segments.slice(0, 6).map(seg => ({
        label: seg.name || seg.id,
        value: Number.isFinite(segPowers[seg.id]) ? signedWatts(segPowers[seg.id]) : `${fmt(seg.net, 2)} m²`,
        tone: segPowers[seg.id] >= 0 ? "amber" : "neutral",
      })),
    ],
  };

  const layerRows = (wallPreview?.layers || []).map(layer => {
    const mm = fmt((layer.effective || 0) * 1000, 1);
    const name = layer.name || layer.id;
    let rVal = "—";
    let tone = "neutral";
    let label = `${name} ${mm} mm`;
    if (layer.kind === "equivalent_resistance" && Number.isFinite(layer.resistance_m2_k_w)) {
      rVal = `+${fmt(layer.resistance_m2_k_w, 3)} m² K/W`;
      tone = "cyan";
      label = name;
    } else if (layer.kind === "air_gap") {
      rVal = `${mm} mm 气隙`;
      tone = "cyan";
    } else if (Number.isFinite(layer.conductivity_w_m_k) && layer.conductivity_w_m_k > 0) {
      const r = (layer.effective || 0) / layer.conductivity_w_m_k;
      rVal = `+${fmt(r, r > 0 && r < 0.001 ? 5 : 3)} m² K/W`;
      tone = layer.soft ? "emerald" : "neutral";
    }
    return {label, value: rVal, tone};
  });
  if (wallPreview?.compression > 1e-6) {
    layerRows.push({label: "隔热棉压缩量", value: `-${fmt(wallPreview.compression * 1000, 1)} mm`, tone: "amber"});
  }

  const line2Breakdown = {
    title: "壁面层栈与净空闭合",
    headline: `${fillPct}% (${usedMm} / ${clearanceMm} mm)`,
    headlineTone: wallPreview?.conflict ? "danger" : wallPreview?.compression > 0 ? "amber" : "emerald",
    subtitle: activeWallRow
      ? `${activeWallRow.segment.name || activeWallRow.segment.id} 净蒙皮区${sharedCount > 1 ? ` (共享 ${sharedCount} 舱段)` : ""}`
      : "无层栈",
    rows: layerRows,
    footer: wallPreview?.conflict ? {label: "净空状态", value: wallPreview.conflict, tone: "danger"}
      : {label: "有效空气夹层", value: `${wallPreview?.gaps?.length ?? 0} 层`, tone: "cyan"},
  };

  const line3Breakdown = {
    title: "气密地板与端隔板",
    headline: globalFloorEnabled ? `${activeFloors.length} / ${floors.length} 启用` : "全局已旁路",
    headlineTone: globalFloorEnabled && activeFloors.length ? "emerald" : "amber",
    subtitle: `${bulkheads.length} 端隔板 / ${floors.length} 地板实例`,
    rows: [
      ...floors.slice(0, 5).map(item => {
        const on = floorActive(model, item);
        const design = floorDesign(model, item);
        return {
          label: item.name || item.id,
          value: on ? `${fmt(item.area_m2, 2)} m² (${design.mode === "specified_u_v1" ? "U" : "梁"})` : "已旁路",
          tone: on ? "emerald" : "neutral",
        };
      }),
      {label: "端隔板总数", value: `${bulkheads.length} 个`, tone: "cyan"},
    ],
  };

  const line4Breakdown = {
    title: "透明面与长桁配置",
    headline: `${totalPanes} 片`,
    headlineTone: "amber",
    subtitle: `${windows.length} 透明面组 / ${stringerRuns.length} 长桁组`,
    rows: [
      ...windows.slice(0, 6).map(item => ({
        label: item.name || item.id,
        value: `${item.count} 片 / ${fmt(item.area_m2, 3)} m²`,
        tone: "cyan",
      })),
      ...(stringerRuns.length ? [{label: "长桁布置组", value: `${stringerRuns.length} 组`, tone: "neutral"}] : []),
    ],
  };

  return <div className="tno-lines-stack" data-testid="thermal-production-lines" data-schema-version="3">
    <TnoLineCard index="01" testId="airframe" title="机身站位与舱段" badge={`${geo.frames.length} 框`}
      fullVisual breakdown={line1Breakdown} visual={blueprint && <div className="left-rail-blueprint tno-blueprint-host">{blueprint}</div>}/>
    <TnoLineCard index="02" testId="wall-stack" title="壁面层栈与净空" badge={clearanceMm ? `${clearanceMm} mm` : "层栈"}
      warning={!!wallPreview?.conflict}
      breakdown={line2Breakdown}
      onClick={() => onNavigateEditor?.("layer_stack")}
      visual={<WallCrossSectionSvg layers={wallPreview?.layers || []}/>}
      controls={<div className="tno-control-stack">
        {skinRows.length > 1 && <div className="tno-inline-metric" onClick={event => event.stopPropagation()}>
          <span title={activeWallRow?.segment?.name || activeWallRow?.segment?.id}>
            {activeWallRow?.segment?.name || activeWallRow?.segment?.id}
          </span>
          <span className="inline-flex items-center gap-0.5">
            <Button type="button" variant="ghost" size="icon-xs" aria-label="上一舱段层栈"
              onClick={() => setStackIndex(prev => (prev - 1 + skinRows.length) % skinRows.length)}><ChevronLeft size={12}/></Button>
            <Button type="button" variant="ghost" size="icon-xs" aria-label="下一舱段层栈"
              onClick={() => setStackIndex(prev => (prev + 1) % skinRows.length)}><ChevronRight size={12}/></Button>
          </span>
        </div>}
        <TnoSlotGrid total={15} active={Math.min(15, (wallPreview?.layers?.length || 0) + (wallPreview?.gaps?.length || 0))}
          tone="cyan" label="层栈通道格栅"/>
        <TnoSegmentedMeter ratio={fillRatio} total={10}
          tone={wallPreview?.conflict ? "danger" : wallPreview?.compression > 0 ? "amber" : "emerald"}
          label="净空闭合比例"/>
        {targetLayer && <TnoStepControl testId="wall-insulation" label={targetLayer.name || "隔热层厚度"}
          value={insMm} unit="mm" step={1} multipliers={[1, 5]} min={1} max={2000} precision={1}
          disabled={busy} onChange={setWallInsulationMm}/>}
      </div>}/>
    <TnoLineCard index="03" testId="floor-bulkhead" title="气密地板与端隔板"
      badge={globalFloorEnabled ? `${activeFloors.length} 地板` : "旁路"}
      badgeTone={globalFloorEnabled ? "emerald" : "amber"}
      breakdown={line3Breakdown}
      onClick={() => onNavigateEditor?.("floor")}
      visual={<FloorBulkheadSvg active={globalFloorEnabled && activeFloors.length > 0}/>}
      controls={<div className="tno-control-stack">
        <div className="tno-switch-row" onClick={event => event.stopPropagation()}>
          <span>全局地板</span>
          <Switch size="sm" aria-label="全局地板开关" checked={globalFloorEnabled} disabled={busy}
            onCheckedChange={checked => commitModel({...model, project_floor_enabled: checked})}/>
        </div>
        <TnoSegmentedMeter total={4} activeCount={globalFloorEnabled ? Math.min(4, activeFloors.length + (bulkheads.length > 0 ? 1 : 0)) : 0}
          tone={globalFloorEnabled ? "emerald" : "amber"} label="地板与隔板门控状态"/>
        <div className="tno-inline-metric"><span>端隔板</span><b>{bulkheads.length} 个</b></div>
      </div>}/>
    <TnoLineCard index="04" testId="glazing-stringer" title="透明面与长桁" badge={`${totalPanes} 片`}
      breakdown={line4Breakdown}
      onClick={() => onNavigateEditor?.("geometry")}
      visual={<GlazingSolarSvg/>}
      controls={<div className="tno-control-stack">
        <TnoSlotGrid total={15} active={Math.min(15, totalPanes)} tone="amber" label="透明面片数矩阵"/>
        {primaryWindow ? <TnoStepControl testId="glazing-count" label={primaryWindow.name || "透明面数量"}
          value={primaryWindow.count ?? 0} unit="片" step={1} multipliers={[1, 5]} min={0} max={10000} precision={0}
          disabled={busy} onChange={setPrimaryWindowCount}/>
          : <div className="tno-inline-metric"><span>长桁组</span><b>{stringerRuns.length}</b></div>}
      </div>}/>
    <Popover open={addOpen} onOpenChange={setAddOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" className="tno-add-card" data-testid="tno-add-entity-card" disabled={busy || !canAddAny}>
          <Plus size={18}/><span>添加结构实体</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent side="right" align="end" className="tno-add-popover">
        <div className="tno-add-title">快速新增结构实体</div>
        <div className="tno-add-actions">
          <Button type="button" variant="ghost" size="sm" data-tno-add-kind="segment" disabled={!canAddSegment} onClick={() => quickAddEntity("segment")}>
            <Layers size={14}/><span>新增舱段</span>
          </Button>
          <Button type="button" variant="ghost" size="sm" data-tno-add-kind="bulkhead" disabled={!canAddBulkhead} onClick={() => quickAddEntity("bulkhead")}>
            <SeparatorVertical size={14}/><span>新增端隔板</span>
          </Button>
          <Button type="button" variant="ghost" size="sm" data-tno-add-kind="window" disabled={!canAddWindow} onClick={() => quickAddEntity("window")}>
            <Sparkles size={14}/><span>新增透明面</span>
          </Button>
          <Button type="button" variant="ghost" size="sm" data-tno-add-kind="floor" disabled={!canAddFloor} onClick={() => quickAddEntity("floor")}>
            <PanelsLeftBottom size={14}/><span>新增气密地板</span>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  </div>;
}

/** Thermal-cabin domain plugin slot for TnoProductionRail supporting both v2 historical (including v3 wrappers) and v3 parametric projects. @param {object} props */
export function ThermalProductionLines(props) {
  if (isParametricThermal(props.project)) {
    return <ParametricThermalLines {...props}/>;
  }
  return <HistoricalThermalLines {...props}/>;
}

/** Programmatically render a proportional TNO CAD aircraft wireframe silhouette from preset geometry (zero hardcoded preset IDs). @param {object} preset */
export function renderThermalCatalogSilhouette(preset) {
  const project = preset?.default_project || {};
  const isV3 = isParametricThermal(project);
  const hist = project.aircraft || project.model || {};
  const frames = isV3 ? (project.model.frames || []) : (hist.frames || []);
  const segments = isV3 ? (project.model.segments || []) : (hist.segments || []);
  const frameCount = frames.length || (hist.frame_range
    ? hist.frame_range.last - hist.frame_range.first + 1 : 0);
  const lengthM = isV3
    ? frames.reduce((sum, item) => sum + (Number(item.spacing_to_next_m) || 0), 0)
    : segments.reduce((sum, item) => sum + (Number(item.length_m) || 0), 0);
  const panes = isV3
    ? (project.model.windows || []).reduce((sum, item) => sum + (Number(item.count) || 0), 0)
    : (hist.glazing_conduction || []).reduce((sum, item) => sum + (Number(item.count) || 0), 0);
  const zones = isV3 ? (project.model.zones || []).length : Math.min(2, segments.length || 1);
  const firstLabel = isV3 ? (frames[0]?.label || frames[0]?.id || "0") : String(hist.frame_range?.first ?? 4);
  const lastLabel = isV3 ? (frames.at(-1)?.label || frames.at(-1)?.id || String(frameCount)) : String(hist.frame_range?.last ?? 26);

  // Choose fuselage aspect dynamically from actual frame count & length (never by ID)
  const isAirliner = frameCount >= 30 || lengthM >= 18;
  const isCompactCockpit = frameCount > 0 && frameCount <= 11 && zones <= 1;
  const tickCount = Math.min(14, Math.max(4, Math.round(frameCount / (isAirliner ? 5 : 2)) || 6));
  const windowDots = Math.min(16, Math.max(0, isAirliner ? Math.round(panes / 4) : panes));

  return <svg className="tno-catalog-svg" viewBox="0 0 180 62" aria-hidden="true">
    {isCompactCockpit ? <>
      <path d="M22 39 Q56 17 110 20 L152 27 L166 22 L162 39 L152 44 H30 Q18 44 22 39 Z"
        fill="#28d7b812" stroke="#9ceee2" strokeWidth="1.25"/>
      <path d="M56 22 Q86 11 112 22 Z" fill="#38bdf826" stroke="#28d7b8" strokeWidth="1.1"/>
      <line x1="20" y1="34" x2="162" y2="34" stroke="#28d7b844" strokeWidth="0.7" strokeDasharray="4 2"/>
    </> : isAirliner ? <>
      <path d="M16 34 C22 25 36 22 54 22 H134 L156 12 L162 12 L152 28 L164 33 L152 38 L134 42 H44 C26 42 16 39 16 34 Z"
        fill="#28d7b810" stroke="#9ceee2" strokeWidth="1.2"/>
      <path d="M24 29 H36 V33 H21 Z" fill="#38bdf830" stroke="#28d7b8" strokeWidth="0.9"/>
      <path d="M68 41 L98 49 H108 L88 41" fill="#28d7b818" stroke="#28d7b8aa" strokeWidth="0.9"/>
      {Array.from({length: windowDots}, (_, i) => (
        <rect key={i} x={42 + i * (86 / Math.max(1, windowDots))} y="27" width="3" height="4" rx="1" fill="#9ceee2cc"/>
      ))}
    </> : <>
      <path d="M22 36 C28 24 44 20 62 20 H128 L152 13 L158 14 L148 31 L156 36 L142 42 H46 C30 42 22 40 22 36 Z"
        fill="#28d7b812" stroke="#9ceee2" strokeWidth="1.2"/>
      <path d="M32 28 H46 V33 H28 Z" fill="#38bdf830" stroke="#28d7b8" strokeWidth="0.9"/>
      {Array.from({length: Math.min(8, Math.max(3, windowDots))}, (_, i) => (
        <rect key={i} x={54 + i * 9} y="27" width="4" height="5" rx="1.5" fill="#9ceee2cc"/>
      ))}
    </>}
    {Array.from({length: tickCount}, (_, i) => {
      const x = 36 + (i / Math.max(1, tickCount - 1)) * 102;
      return <line key={i} x1={x} y1="22" x2={x} y2="41" stroke="#28d7b838" strokeWidth="0.7"/>;
    })}
    <line x1="22" y1="52" x2="156" y2="52" stroke="#28d7b866" strokeWidth="0.8"/>
    <line x1="22" y1="49" x2="22" y2="55" stroke="#28d7b8aa" strokeWidth="0.9"/>
    <line x1="156" y1="49" x2="156" y2="55" stroke="#28d7b8aa" strokeWidth="0.9"/>
    <text x="89" y="59" textAnchor="middle" fill="#9ceee2" fontSize="8" fontFamily="var(--font-mono)">
      {`Fr.${firstLabel}-${lastLabel}${lengthM > 0 ? " / " + fmt(lengthM, 1) + " m" : ""}`}
    </text>
  </svg>;
}
