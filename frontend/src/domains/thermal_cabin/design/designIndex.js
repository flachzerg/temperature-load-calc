/**
 * Global parameter indexer, diff detector, and smart variant naming helper for vnext-1 models.
 * Pure JS (zero DOM/React/Windows dependency) so it can be shared by AircraftDesignDock,
 * SaveBeforeCalculateDialog, and unit tests.
 */

const TAB_LABELS = Object.freeze({
  skeleton: "温区与隔板",
  frames: "隔框与长桁",
  wall: "壁板与材料",
  floor_glazing: "地板、舷窗与内热源",
});

const ENUM_LABELS = Object.freeze({
  direct: "直接给定 h",
  velocity: "按风速关联",
  max_projection: "最大投影扫描",
  direct_projection: "固定方位角",
  side_independent: "分侧独立投影",
  full: "整周",
  left: "左侧",
  right: "右侧",
  sector: "扇区",
  opaque_given: "给定蒙皮面积",
  gross_given: "给定毛面积",
  geometry: "几何推导",
  specified_u: "等效传热系数 U",
  layered_beam: "分层夹层+地板梁",
  handoff_wingbox: "中央翼盒地板",
  fixed: "固定厚度",
  residual: "自动余量",
  equivalent_r: "等效热阻",
});

const FLOOR_TEMP_MODE_LABELS = Object.freeze({
  ambient: "环境温度",
  wingbox: "翼盒温度",
  fixed: "指定温度",
  adjacent: "相邻温区",
});

/** Round floating values cleanly for display and epsilon-tolerant equality. @param {unknown} v @param {number} scale */
function formatScaled(v, scale = 1) {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return v ? "启用" : "关闭";
  if (typeof v === "string") return ENUM_LABELS[v] || v;
  if (typeof v === "number" && Number.isFinite(v)) {
    const scaled = v * scale;
    const rounded = Math.abs(scaled) < 1e-12 ? 0 : Number(scaled.toPrecision(6));
    return String(rounded);
  }
  return String(v);
}

/** Check whether two engineering values differ beyond floating-point noise. @param {unknown} a @param {unknown} b */
function valuesDiffer(a, b) {
  if (a === b) return false;
  if (a == null && b == null) return false;
  if (typeof a === "number" && typeof b === "number") {
    if (!Number.isFinite(a) && !Number.isFinite(b)) return false;
    return Math.abs(a - b) > 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  }
  return JSON.stringify(a) !== JSON.stringify(b);
}

/** Normalize symbols for ASCII/Greek search matching (e.g. "lambda" matches "λ", "delta" matches "δ"). @param {string} s */
function searchAliases(symbol) {
  const s = String(symbol || "");
  const extra = [];
  if (s.includes("λ")) extra.push("lambda", "k");
  if (s.includes("δ")) extra.push("delta", "thickness");
  if (s.includes("ε")) extra.push("epsilon", "emissivity");
  if (s.includes("τ")) extra.push("tau", "transmittance");
  if (s.includes("Δ")) extra.push("delta", "dx");
  if (s.includes("ρ")) extra.push("rho", "density");
  return extra.join(" ");
}

/** Find a matching entity in a baseline array by stable `id`, falling back to index. @param {Array|undefined} arr @param {object} item @param {number} index */
function matchEntity(arr, item, index) {
  if (!Array.isArray(arr)) return undefined;
  if (item?.id != null) {
    const byId = arr.find((row) => row?.id === item.id);
    if (byId) return byId;
  }
  return arr[index];
}

/**
 * Build a searchable, diffable catalog of every editable parameter in a vnext-1 model.
 * @param {object|null|undefined} currentModel
 * @param {object|null|undefined} [savedModel]
 * @returns {{entries: object[], changedEntries: object[], countsByTab: Record<string, number>}}
 */
export function indexVNextParameters(currentModel, savedModel = null) {
  if (!currentModel || currentModel.model_version !== "vnext-1") {
    return {entries: [], changedEntries: [], countsByTab: {skeleton: 0, frames: 0, wall: 0, floor_glazing: 0}};
  }
  const base = savedModel?.model_version === "vnext-1" ? savedModel : null;
  const entries = [];

  /** Append one indexed parameter entry. */
  function push({
    path,
    tabId,
    group,
    label,
    symbol = "",
    unit = "",
    scale = 1,
    currentValue,
    baseValue,
    currentDisplay,
    baseDisplay,
    canRevert = true,
    revertPath,
    revertValue,
    summaryTag = "",
  }) {
    const hasBase = Boolean(base);
    const changed = hasBase ? valuesDiffer(currentValue, baseValue) : false;
    const currentText = currentDisplay ?? formatScaled(currentValue, scale);
    const baseText = hasBase ? (baseDisplay ?? formatScaled(baseValue, scale)) : currentText;
    entries.push({
      id: path,
      path,
      tabId,
      tabLabel: TAB_LABELS[tabId] || tabId,
      group,
      label,
      symbol,
      unit,
      scale,
      currentValue,
      baseValue: hasBase ? baseValue : currentValue,
      currentText,
      baseText,
      changed,
      canRevert: canRevert && hasBase,
      ...(revertPath ? {revertPath, revertValue} : {}),
      summaryTag,
      searchText: `${label} ${group} ${symbol} ${searchAliases(symbol)} ${unit} ${path} ${currentText}`.toLowerCase(),
    });
  }

  // 1. Global skeleton & model defaults
  push({
    path: "model.name",
    tabId: "skeleton",
    group: "机体概览",
    label: "机型名称",
    currentValue: currentModel.name,
    baseValue: base?.name,
    canRevert: true,
  });
  push({
    path: "model.reference_datum_m",
    tabId: "skeleton",
    group: "机体概览",
    label: "基准参考站位",
    symbol: "x₀",
    unit: "m",
    currentValue: currentModel.reference_datum_m,
    baseValue: base?.reference_datum_m,
  });
  push({
    path: "model.floor_enabled",
    tabId: "floor_glazing",
    group: "气密地板",
    label: "整机气密地板总开关",
    currentValue: Boolean(currentModel.floor_enabled),
    baseValue: base ? Boolean(base.floor_enabled) : undefined,
    summaryTag: currentModel.floor_enabled ? "启用地板" : "关闭地板",
  });

  // Zones
  const zones = Array.isArray(currentModel.zones) ? currentModel.zones : [];
  zones.forEach((zone, i) => {
    const baseZone = matchEntity(base?.zones, zone, i);
    const zName = zone.name || zone.id || `温区 ${i + 1}`;
    push({
      path: `model.zones.${i}.default_temp_c`,
      tabId: "skeleton",
      group: `温区 ${zName}`,
      label: `${zName} 设定舱温`,
      symbol: "T_cab",
      unit: "°C",
      currentValue: zone.default_temp_c,
      baseValue: baseZone?.default_temp_c,
      summaryTag: `${zName}舱温${formatScaled(zone.default_temp_c)}℃`,
    });
  });

  // Partitions / Bulkheads
  const parts = Array.isArray(currentModel.partitions) ? currentModel.partitions : [];
  parts.forEach((part, i) => {
    const basePart = matchEntity(base?.partitions, part, i);
    const pName = part.name || part.id || `隔板 ${i + 1}`;
    push({
      path: `model.partitions.${i}.area_m2`,
      tabId: "skeleton",
      group: `隔板 ${pName}`,
      label: `${pName} 传热面积`,
      symbol: "A_bh",
      unit: "m²",
      currentValue: part.area_m2,
      baseValue: basePart?.area_m2,
    });
    push({
      path: `model.partitions.${i}.insulation_m`,
      tabId: "skeleton",
      group: `隔板 ${pName}`,
      label: `${pName} 绝热层厚度`,
      symbol: "δ_ins",
      unit: "mm",
      scale: 1000,
      currentValue: part.insulation_m,
      baseValue: basePart?.insulation_m,
      summaryTag: `${pName}绝热${formatScaled(part.insulation_m, 1000)}mm`,
    });
  });

  // Thermal defaults
  const td = currentModel.thermal_defaults || {};
  const btd = base?.thermal_defaults || {};
  const defaultSpecs = [
    ["skin_thickness_m", "共享蒙皮厚度", "δ_skin", "mm", 1000, "蒙皮"],
    ["skin_conductivity_w_m_k", "共享蒙皮导热系数", "λ_skin", "W/(m K)", 1, "蒙皮λ"],
    ["insulation_thickness_m", "共享绝热层厚度", "δ_ins", "mm", 1000, "绝热层"],
    ["insulation_conductivity_w_m_k", "共享绝热层导热系数", "λ_ins", "W/(m K)", 1, "绝热λ"],
    ["liner_thickness_m", "共享内饰板厚度", "δ_liner", "mm", 1000, "内饰板"],
    ["liner_conductivity_w_m_k", "共享内饰板导热系数", "λ_liner", "W/(m K)", 1, "内饰λ"],
    ["cabin_convection_mode", "舱内对流模式", "", "", 1, "舱内对流"],
    ["cabin_h_w_m2_k", "舱内对流换热系数", "h_i", "W/(m² K)", 1, "舱内h"],
    ["cabin_velocity_m_s", "舱内空气流速", "v_cab", "m/s", 1, "舱内风速"],
    ["emissivity_hot", "夹层热侧发射率", "ε_h", "", 1, "热侧ε"],
    ["emissivity_cold", "夹层冷侧发射率", "ε_c", "", 1, "冷侧ε"],
  ];
  for (const [key, label, symbol, unit, scale, shortTag] of defaultSpecs) {
    if (td[key] === undefined && btd[key] === undefined) continue;
    push({
      path: `model.thermal_defaults.${key}`,
      tabId: "wall",
      group: "整机壁面共享物性",
      label,
      symbol,
      unit,
      scale,
      currentValue: td[key],
      baseValue: btd[key],
      summaryTag: unit === "mm" ? `${shortTag}${formatScaled(td[key], scale)}mm` : `${shortTag}${formatScaled(td[key], scale)}`,
    });
  }

  // Materials
  const mats = Array.isArray(currentModel.materials) ? currentModel.materials : [];
  mats.forEach((mat, i) => {
    const baseMat = matchEntity(base?.materials, mat, i);
    const mName = mat.name || mat.id || `材料 ${i + 1}`;
    push({
      path: `model.materials.${i}.conductivity_w_m_k`,
      tabId: "wall",
      group: `材料库 ${mName}`,
      label: `${mName} 导热系数`,
      symbol: "λ",
      unit: "W/(m K)",
      currentValue: mat.conductivity_w_m_k,
      baseValue: baseMat?.conductivity_w_m_k,
      summaryTag: `${mName}λ${formatScaled(mat.conductivity_w_m_k)}`,
    });
  });

  // Solar policy
  const sp = currentModel.solar_policy || {};
  const bsp = base?.solar_policy || {};
  push({
    path: "model.solar_policy.mode",
    tabId: "floor_glazing",
    group: "太阳投影策略",
    label: "太阳辐射投影口径",
    currentValue: sp.mode,
    baseValue: bsp.mode,
    summaryTag: ENUM_LABELS[sp.mode] || "太阳投影",
  });
  push({
    path: "model.solar_policy.azimuth_deg",
    tabId: "floor_glazing",
    group: "太阳投影策略",
    label: "太阳方位角",
    symbol: "α_s",
    unit: "°",
    currentValue: sp.azimuth_deg,
    baseValue: bsp.azimuth_deg,
  });
  push({
    path: "model.solar_policy.elevation_deg",
    tabId: "floor_glazing",
    group: "太阳投影策略",
    label: "太阳高度角",
    symbol: "h_s",
    unit: "°",
    currentValue: sp.elevation_deg,
    baseValue: bsp.elevation_deg,
  });

  // Frame stations (summary + individual stations)
  const frames = Array.isArray(currentModel.frame_stations) ? currentModel.frame_stations : [];
  frames.forEach((frame, i) => {
    const baseFrame = matchEntity(base?.frame_stations, frame, i);
    const fLbl = `第${frame.label || i + 1}框`;
    if (i < frames.length - 1) {
      push({
        path: `model.frame_stations.${i}.spacing_to_next_m`,
        tabId: "frames",
        group: `隔框 ${fLbl}`,
        label: `${fLbl} 框间距`,
        symbol: "Δx",
        unit: "m",
        currentValue: frame.spacing_to_next_m,
        baseValue: baseFrame?.spacing_to_next_m,
        canRevert: Boolean(baseFrame),
      });
    }
    push({
      path: `model.frame_stations.${i}.height_m`,
      tabId: "frames",
      group: `隔框 ${fLbl}`,
      label: `${fLbl} 框高`,
      symbol: "H_f",
      unit: "mm",
      scale: 1000,
      currentValue: frame.height_m,
      baseValue: baseFrame?.height_m,
      canRevert: Boolean(baseFrame),
    });
    push({
      path: `model.frame_stations.${i}.thickness_m`,
      tabId: "frames",
      group: `隔框 ${fLbl}`,
      label: `${fLbl} 框腹板厚`,
      symbol: "t_f",
      unit: "mm",
      scale: 1000,
      currentValue: frame.thickness_m,
      baseValue: baseFrame?.thickness_m,
      canRevert: Boolean(baseFrame),
    });
    push({
      path: `model.frame_stations.${i}.perimeter_m`,
      tabId: "frames",
      group: `隔框 ${fLbl}`,
      label: `${fLbl} 截面周长`,
      symbol: "P",
      unit: "m",
      currentValue: frame.perimeter_m,
      baseValue: baseFrame?.perimeter_m,
      canRevert: Boolean(baseFrame),
    });
  });

  // Segments: geometry, stringers, wall (rib & net_skin), floor, windows
  const segments = Array.isArray(currentModel.segments) ? currentModel.segments : [];
  segments.forEach((seg, si) => {
    const baseSeg = matchEntity(base?.segments, seg, si);
    const sName = seg.name || seg.id || `舱段 ${si + 1}`;

    push({
      path: `model.segments.${si}.skin_area.value_m2`,
      tabId: "skeleton",
      group: `舱段 ${sName}`,
      label: `${sName} 蒙皮面积`,
      symbol: "A_skin",
      unit: "m²",
      currentValue: seg.skin_area?.value_m2,
      baseValue: baseSeg?.skin_area?.value_m2,
      canRevert: Boolean(baseSeg),
    });

    // Typical stringers
    (seg.stringers || []).forEach((st, ji) => {
      const baseSt = matchEntity(baseSeg?.stringers, st, ji);
      const stName = st.name || `长桁 ${ji + 1}`;
      push({
        path: `model.segments.${si}.stringers.${ji}.count`,
        tabId: "frames",
        group: `${sName} ${stName}`,
        label: `${sName} ${stName} 根数`,
        symbol: "N_str",
        unit: "根",
        currentValue: st.count,
        baseValue: baseSt?.count,
        canRevert: Boolean(baseSt),
        summaryTag: `${sName}长桁${formatScaled(st.count)}根`,
      });
      push({
        path: `model.segments.${si}.stringers.${ji}.height_m`,
        tabId: "frames",
        group: `${sName} ${stName}`,
        label: `${sName} ${stName} 桁高`,
        symbol: "H_s",
        unit: "mm",
        scale: 1000,
        currentValue: st.height_m,
        baseValue: baseSt?.height_m,
        canRevert: Boolean(baseSt),
      });
    });

    // Wall sections: rib and net_skin
    for (const [region, regionLabel] of [["rib", "框桁肋片区"], ["net_skin", "净蒙皮区"]]) {
      const sec = seg.wall?.[region];
      const baseSec = baseSeg?.wall?.[region];
      if (!sec) continue;
      push({
        path: `model.segments.${si}.wall.${region}.clearance_m`,
        tabId: "wall",
        group: `${sName} ${regionLabel}`,
        label: `${sName} ${regionLabel} 壁板腔深`,
        symbol: "H_clr",
        unit: "mm",
        scale: 1000,
        currentValue: sec.clearance_m,
        baseValue: baseSec?.clearance_m,
        canRevert: Boolean(baseSec),
        summaryTag: `${sName}腔深${formatScaled(sec.clearance_m, 1000)}mm`,
      });
      push({
        path: `model.segments.${si}.wall.${region}.insulation.thickness_m`,
        tabId: "wall",
        group: `${sName} ${regionLabel}`,
        label: `${sName} ${regionLabel} 隔热层厚`,
        symbol: "δ_ins",
        unit: "mm",
        scale: 1000,
        currentValue: sec.insulation?.thickness_m ?? td.insulation_thickness_m,
        baseValue: baseSec ? (baseSec.insulation?.thickness_m ?? btd.insulation_thickness_m) : undefined,
        canRevert: Boolean(baseSec),
        summaryTag: `隔热层${formatScaled(sec.insulation?.thickness_m ?? td.insulation_thickness_m, 1000)}mm`,
      });
      push({
        path: `model.segments.${si}.wall.${region}.insulation.conductivity_w_m_k`,
        tabId: "wall",
        group: `${sName} ${regionLabel}`,
        label: `${sName} ${regionLabel} 隔热层导热系数`,
        symbol: "λ_ins",
        unit: "W/(m K)",
        currentValue: sec.insulation?.conductivity_w_m_k ?? td.insulation_conductivity_w_m_k,
        baseValue: baseSec ? (baseSec.insulation?.conductivity_w_m_k ?? btd.insulation_conductivity_w_m_k) : undefined,
        canRevert: Boolean(baseSec),
        summaryTag: `绝热λ${formatScaled(sec.insulation?.conductivity_w_m_k ?? td.insulation_conductivity_w_m_k)}`,
      });
      push({
        path: `model.segments.${si}.wall.${region}.skin.thickness_m`,
        tabId: "wall",
        group: `${sName} ${regionLabel}`,
        label: `${sName} ${regionLabel} 蒙皮厚`,
        symbol: "δ_skin",
        unit: "mm",
        scale: 1000,
        currentValue: sec.skin?.thickness_m ?? td.skin_thickness_m,
        baseValue: baseSec ? (baseSec.skin?.thickness_m ?? btd.skin_thickness_m) : undefined,
        canRevert: Boolean(baseSec),
      });
      push({
        path: `model.segments.${si}.wall.${region}.liner.thickness_m`,
        tabId: "wall",
        group: `${sName} ${regionLabel}`,
        label: `${sName} ${regionLabel} 内饰板厚`,
        symbol: "δ_liner",
        unit: "mm",
        scale: 1000,
        currentValue: sec.liner?.thickness_m ?? td.liner_thickness_m,
        baseValue: baseSec ? (baseSec.liner?.thickness_m ?? btd.liner_thickness_m) : undefined,
        canRevert: Boolean(baseSec),
      });
    }

    // Floor
    if (seg.floor) {
      const bf = baseSeg?.floor;
      push({
        path: `model.segments.${si}.floor.enabled`,
        tabId: "floor_glazing",
        group: `${sName} 地板`,
        label: `${sName} 启用气密地板`,
        currentValue: Boolean(seg.floor.enabled),
        baseValue: bf ? Boolean(bf.enabled) : undefined,
        canRevert: Boolean(bf),
      });
      if (seg.floor.enabled) {
        push({
          path: `model.segments.${si}.floor.area_m2`,
          tabId: "floor_glazing",
          group: `${sName} 地板`,
          label: `${sName} 地板面积`,
          symbol: "A_flr",
          unit: "m²",
          currentValue: seg.floor.area_m2,
          baseValue: bf?.area_m2,
          canRevert: Boolean(bf),
        });
        const curAdj = seg.floor.adjacent;
        const baseAdj = bf?.adjacent;
        if (curAdj?.temp_mode !== undefined || baseAdj?.temp_mode !== undefined) {
          push({
            path: `model.segments.${si}.floor.adjacent.temp_mode`,
            tabId: "floor_glazing",
            group: `${sName} 地板`,
            label: `${sName} 地板下邻边界模式`,
            currentValue: curAdj?.temp_mode,
            baseValue: baseAdj?.temp_mode,
            currentDisplay: FLOOR_TEMP_MODE_LABELS[curAdj?.temp_mode] ?? formatScaled(curAdj?.temp_mode),
            baseDisplay: FLOOR_TEMP_MODE_LABELS[baseAdj?.temp_mode] ?? formatScaled(baseAdj?.temp_mode),
            canRevert: Boolean(baseAdj),
            revertPath: baseAdj ? `model.segments.${si}.floor.adjacent` : undefined,
            revertValue: baseAdj ? structuredClone(baseAdj) : undefined,
          });
        }
        if (curAdj?.temp_mode === "fixed") {
          const bothFixedValid = baseAdj?.temp_mode === "fixed" && Number.isFinite(baseAdj?.fixed_temp_c);
          push({
            path: `model.segments.${si}.floor.adjacent.fixed_temp_c`,
            tabId: "floor_glazing",
            group: `${sName} 地板`,
            label: `${sName} 地板下邻指定温度`,
            symbol: "T_adj",
            unit: "°C",
            currentValue: curAdj.fixed_temp_c,
            baseValue: baseAdj?.fixed_temp_c,
            canRevert: Boolean(bothFixedValid || baseAdj),
            revertPath: !bothFixedValid && baseAdj ? `model.segments.${si}.floor.adjacent` : undefined,
            revertValue: !bothFixedValid && baseAdj ? structuredClone(baseAdj) : undefined,
          });
        }
        if (seg.floor.method === "specified_u") {
          push({
            path: `model.segments.${si}.floor.specified_u_w_m2_k`,
            tabId: "floor_glazing",
            group: `${sName} 地板`,
            label: `${sName} 地板传热系数`,
            symbol: "U_flr",
            unit: "W/(m² K)",
            currentValue: seg.floor.specified_u_w_m2_k,
            baseValue: bf?.specified_u_w_m2_k,
            canRevert: Boolean(bf),
            summaryTag: `地板U${formatScaled(seg.floor.specified_u_w_m2_k)}`,
          });
        }
      }
    }

    // Windows
    (seg.windows || []).forEach((win, wi) => {
      const bw = matchEntity(baseSeg?.windows, win, wi);
      const wName = win.name || win.id || `窗组 ${wi + 1}`;
      push({
        path: `model.segments.${si}.windows.${wi}.count`,
        tabId: "floor_glazing",
        group: `${sName} ${wName}`,
        label: `${wName} 数量`,
        symbol: "N_w",
        unit: "扇",
        currentValue: win.count,
        baseValue: bw?.count,
        canRevert: Boolean(bw),
        summaryTag: `${wName}${formatScaled(win.count)}扇`,
      });
      push({
        path: `model.segments.${si}.windows.${wi}.area_m2`,
        tabId: "floor_glazing",
        group: `${sName} ${wName}`,
        label: `${wName} 单窗面积`,
        symbol: "A_w",
        unit: "m²",
        currentValue: win.area_m2,
        baseValue: bw?.area_m2,
        canRevert: Boolean(bw),
      });
      push({
        path: `model.segments.${si}.windows.${wi}.u_w_m2_k`,
        tabId: "floor_glazing",
        group: `${sName} ${wName}`,
        label: `${wName} 传热系数`,
        symbol: "U_w",
        unit: "W/(m² K)",
        currentValue: win.u_w_m2_k,
        baseValue: bw?.u_w_m2_k,
        canRevert: Boolean(bw),
        summaryTag: `${wName}U${formatScaled(win.u_w_m2_k)}`,
      });
      push({
        path: `model.segments.${si}.windows.${wi}.transmittance`,
        tabId: "floor_glazing",
        group: `${sName} ${wName}`,
        label: `${wName} 太阳透射率`,
        symbol: "τ",
        currentValue: win.transmittance,
        baseValue: bw?.transmittance,
        canRevert: Boolean(bw),
        summaryTag: `${wName}τ${formatScaled(win.transmittance)}`,
      });
    });
  });

  // Internal loads
  const loads = Array.isArray(currentModel.internal_loads) ? currentModel.internal_loads : [];
  loads.forEach((row, i) => {
    const baseRow = base?.internal_loads?.[i];
    const zoneLabel = zones.find((z) => z.id === row.zone_id)?.name || row.zone_id || `温区 ${i + 1}`;
    if (Number(row.people_count) > 0 || Number(baseRow?.people_count) > 0) {
      push({
        path: `model.internal_loads.${i}.people_count`,
        tabId: "floor_glazing",
        group: `${zoneLabel} 内部热源`,
        label: `${zoneLabel} 人员数量`,
        symbol: "N_p",
        unit: "人",
        currentValue: row.people_count,
        baseValue: baseRow?.people_count,
        canRevert: Boolean(baseRow),
        summaryTag: `${zoneLabel}${formatScaled(row.people_count)}人`,
      });
    }
    if (Number(row.equipment_w) > 0 || Number(baseRow?.equipment_w) > 0) {
      push({
        path: `model.internal_loads.${i}.equipment_w`,
        tabId: "floor_glazing",
        group: `${zoneLabel} 内部热源`,
        label: `${zoneLabel} 设备发热量`,
        symbol: "Q_eq",
        unit: "W",
        currentValue: row.equipment_w,
        baseValue: baseRow?.equipment_w,
        canRevert: Boolean(baseRow),
        summaryTag: `设备${formatScaled(row.equipment_w)}W`,
      });
    }
  });

  const changedEntries = entries.filter((entry) => entry.changed);
  const countsByTab = {skeleton: 0, frames: 0, wall: 0, floor_glazing: 0};
  for (const entry of changedEntries) {
    if (Object.hasOwn(countsByTab, entry.tabId)) countsByTab[entry.tabId] += 1;
  }
  return {entries, changedEntries, countsByTab};
}

/**
 * Filter indexed parameters by Chinese label, physics symbol, entity name, or path.
 * @param {object[]} entries
 * @param {string} query
 * @param {number} [limit]
 * @returns {object[]}
 */
export function searchVNextParameters(entries, query, limit = 24) {
  const tokens = String(query || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const matches = [];
  for (const entry of entries) {
    if (tokens.every((tok) => entry.searchText.includes(tok))) {
      matches.push(entry);
      if (matches.length >= limit) break;
    }
  }
  return matches;
}

/**
 * Summarize structural & scalar changes between a draft model and its saved baseline.
 * Used for smart variant naming, Pre-Calculation Save Dialog chips, and persisted `change_summary`.
 * @param {object|null|undefined} currentModel
 * @param {object|null|undefined} savedModel
 * @returns {{changedCount: number, topologyChanged: boolean, topologyHints: string[], chips: string[], summaryText: string, suggestedSuffix: string}}
 */
export function summarizeDesignChanges(currentModel, savedModel) {
  if (!currentModel || !savedModel) {
    return {changedCount: 0, topologyChanged: false, topologyHints: [], chips: [], summaryText: "", suggestedSuffix: "改型"};
  }
  const topologyHints = [];
  const chips = [];
  const suffixParts = [];

  const curFrames = Array.isArray(currentModel.frame_stations) ? currentModel.frame_stations.length : 0;
  const baseFrames = Array.isArray(savedModel.frame_stations) ? savedModel.frame_stations.length : 0;
  const df = curFrames - baseFrames;
  if (df !== 0) {
    const tag = `${df > 0 ? "+" : ""}${df}框`;
    topologyHints.push(`隔框数量 ${baseFrames} -> ${curFrames} 框`);
    chips.push(`${df > 0 ? "+" : ""}${df} 隔框`);
    suffixParts.push(tag);
  }

  const curSegs = Array.isArray(currentModel.segments) ? currentModel.segments.length : 0;
  const baseSegs = Array.isArray(savedModel.segments) ? savedModel.segments.length : 0;
  const ds = curSegs - baseSegs;
  if (ds !== 0) {
    topologyHints.push(`舱段数量 ${baseSegs} -> ${curSegs} 段`);
    chips.push(`${ds > 0 ? "+" : ""}${ds} 舱段`);
    suffixParts.push(`${ds > 0 ? "+" : ""}${ds}舱段`);
  }

  const curZones = Array.isArray(currentModel.zones) ? currentModel.zones.length : 0;
  const baseZones = Array.isArray(savedModel.zones) ? savedModel.zones.length : 0;
  const dz = curZones - baseZones;
  if (dz !== 0) {
    topologyHints.push(`温区数量 ${baseZones} -> ${curZones} 区`);
    chips.push(`${dz > 0 ? "+" : ""}${dz} 温区`);
    suffixParts.push(`${curZones}温区`);
  }

  const {changedEntries} = indexVNextParameters(currentModel, savedModel);
  const seenTags = new Set(suffixParts);
  for (const item of changedEntries) {
    if (item.path === "model.name") continue;
    const chip = `${item.label} ${item.baseText} -> ${item.currentText}${item.unit ? " " + item.unit : ""}`;
    if (chips.length < 8) chips.push(chip);
    if (item.summaryTag && !seenTags.has(item.summaryTag) && suffixParts.length < 2) {
      seenTags.add(item.summaryTag);
      suffixParts.push(item.summaryTag);
    }
  }

  const topologyChanged = topologyHints.length > 0;
  const changedCount = Math.max(changedEntries.length, topologyHints.length);
  const suggestedSuffix = suffixParts.length ? suffixParts.join(" ") : "改型";
  const summaryText = chips.slice(0, 3).join("，") || (changedCount > 0 ? `共修改 ${changedCount} 项参数` : "参数微调");
  return {changedCount, topologyChanged, topologyHints, chips, summaryText, suggestedSuffix};
}

/**
 * Generate a clean, human-readable variant name without middle-dot separators.
 * @param {string} baseTitle
 * @param {object|null|undefined} currentModel
 * @param {object|null|undefined} savedModel
 * @returns {string}
 */
export function suggestVariantName(baseTitle, currentModel, savedModel) {
  const cleanBase = String(baseTitle || currentModel?.name || "自定义机型")
    .replace(/\u00b7/g, " ")
    .replace(/\s*\|\s*v\d+$/i, "")
    .trim();
  const {suggestedSuffix} = summarizeDesignChanges(currentModel, savedModel);
  if (!suggestedSuffix || cleanBase.includes(suggestedSuffix)) return `${cleanBase} 改型`;
  return `${cleanBase} ${suggestedSuffix}`;
}
