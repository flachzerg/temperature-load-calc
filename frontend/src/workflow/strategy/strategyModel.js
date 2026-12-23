/** Shared strategy display metadata, companion parameter specs and state helpers. */
import {formatValue} from "../values.js";

export const SHORT_STRATEGY_TITLES = {
  flight_recovery_table_v1: "飞行恢复系数",
  ambient_equal: "等于环境温度",
  prescribed: "指定蒙皮温度",
  compressed_effective_thickness: "压缩有效厚度",
  nominal_thickness: "名义隔热厚度",
  natural_radiation_v1: "自然对流+辐射",
  pure_conduction: "纯导热",
  fixed_h: "给定系数",
  double_cavity_fin_v1: "双空腔与肋片",
  double_cavity_no_fin: "双空腔无肋片",
  endwall_b1_26frame_pressurized: "4 框+26 框增压",
  endwall_b1_4frame: "仅 4 框端隔板",
  max_projection_scan_1deg: "最大扫描 1°",
  side_independent: "侧向独立",
  direct_projection: "指定方向",
  layer_reflection_absorption: "反射吸收模型",
  handoff_cold_factor_0_2: "冷天 0.2 修正",
  constant_no_cold_factor: "不作冷天修正",
  per_case_structural_delta_t: "结构温差 UA",
};

/** Companion parameters aligned strictly with backend effective defaults and bounds. */
export const STRATEGY_FIELD_SPECS = {
  "solar.effective_area/direct_projection": [
    {
      name: "azimuth_deg",
      label: "方位角 α",
      fullLabel: "太阳方位角",
      unit: "°",
      min: 0,
      max: 360,
      defaultValue: 0,
      placeholder: "0（示例 51）",
      storage: "node_config",
      nodeType: "glazing.solve",
    },
    {
      name: "elevation_deg",
      label: "高度角 γ",
      fullLabel: "太阳高度角",
      unit: "°",
      min: 0,
      max: 90,
      defaultValue: 0,
      placeholder: "0（示例 42）",
      storage: "node_config",
      nodeType: "glazing.solve",
    },
  ],
  "skin.boundary/prescribed": [
    {
      name: "skin_c",
      label: "指定蒙皮温度",
      fullLabel: "指定蒙皮温度",
      unit: "°C",
      min: -273.15,
      max: 2000,
      defaultValue: "",
      required: true,
      placeholder: "例如 20",
      storage: "node_config",
      nodeType: "environment.skin_solar",
    },
  ],
  "gap.transfer/fixed_h": [
    {
      name: "fixed_gap_h_w_m2_k",
      label: "气隙换热系数 h",
      fullLabel: "气隙换热系数",
      unit: "W/(m² K)",
      min: 1e-12,
      max: 1e6,
      defaultValue: 5,
      placeholder: "5",
      storage: "solver",
    },
  ],
};

export const PARAM_LINK_FOR_SLOT = {
  "solar.transmittance": {category: "glazing_solar", group: "glazing_optical", label: "查看光学参数"},
  "solar.effective_area": {category: "glazing_solar", group: "glazing_optical", label: "查看光学参数"},
  "ua.definition": {category: "solver_settings", group: "solver", label: "查看求解参数"},
  "gap.transfer": {category: "solver_settings", group: "solver", label: "查看求解参数"},
  "skin.boundary": {category: "envelope_wall", group: "boundary", label: "查看边界参数"},
  "insulation.effective": {category: "envelope_wall", group: "wall", label: "查看围护参数"},
  "floor.transfer": {category: "floor_bulkheads", group: "floor", label: "查看地板参数"},
  "partition.transfer": {category: "floor_bulkheads", group: "bulkheads", label: "查看端隔板参数"},
  "personnel.sensible": {category: "internal_loads", group: "personnel", label: "查看人员参数"},
};

/** Clean presentation-only separators and internal step markers without introducing middle dots. @param {unknown} value */
export function cleanStrategyText(value) {
  return typeof value === "string"
    ? value.replace(/\u00b7/g, " ").replace(/\bn\d{2}\b/g, "")
      .replace(/\bB4\b/g, "4 框前隔板").replace(/\bB26\b/g, "26 框后隔板").trim()
    : "";
}

/** Return the effective selected strategy ID for an interface slot. @param {object} slot @param {Record<string,string>} [strategies] */
export function effectiveStrategyId(slot, strategies) {
  return strategies?.[slot.interface_id] || slot.default_strategy_id || slot.strategies?.[0]?.id || "";
}

/** Return true when the active strategy differs from the slot default. @param {object} slot @param {Record<string,string>} [strategies] */
export function isNonDefaultStrategy(slot, strategies) {
  const active = effectiveStrategyId(slot, strategies);
  return Boolean(active && slot.default_strategy_id && active !== slot.default_strategy_id);
}

/** Return a concise display label for segmented controls and canvas strips. @param {object|string} strategyOrId @param {object} [slot] */
export function shortStrategyTitle(strategyOrId, slot) {
  const id = typeof strategyOrId === "string" ? strategyOrId : strategyOrId?.id;
  if (id && SHORT_STRATEGY_TITLES[id]) return SHORT_STRATEGY_TITLES[id];
  const spec = typeof strategyOrId === "object" && strategyOrId
    ? strategyOrId
    : slot?.strategies?.find(item => item.id === id);
  return cleanStrategyText(spec?.short_title || spec?.title || id || slot?.label || "");
}

/** Return the companion parameter specs required by one interface + strategy pair. @param {string} interfaceId @param {string} strategyId */
export function strategyFieldSpecs(interfaceId, strategyId) {
  if (!interfaceId || !strategyId) return [];
  return STRATEGY_FIELD_SPECS[`${interfaceId}/${strategyId}`] ?? [];
}

/** Identify whether a node.config key is owned by a known strategy companion field. @param {string} nodeType @param {string} key */
export function isStrategyConfigKey(nodeType, key) {
  for (const specs of Object.values(STRATEGY_FIELD_SPECS)) {
    if (specs.some(spec => spec.storage === "node_config" && spec.nodeType === nodeType && spec.name === key)) {
      return true;
    }
  }
  return false;
}

/** Locate the node instance that stores config fields for a slot. @param {object} draft @param {object} slot @param {object} [spec] */
export function resolveSlotOwnerNode(draft, slot, spec) {
  const nodes = draft?.nodes || [];
  if (slot?.nodeId) {
    const exact = nodes.find(node => node.id === slot.nodeId);
    if (exact && (!spec?.nodeType || exact.type === spec.nodeType)) return exact;
  }
  if (spec?.nodeType) {
    const byType = nodes.find(node => node.type === spec.nodeType);
    if (byType) return byType;
  }
  return nodes.find(node => node.strategy_slots?.some(s => s.interface_id === slot?.interface_id)) || null;
}

/** Read a companion field value from the workflow without mutating the draft. @param {object} draft @param {object} slot @param {object} spec */
export function readStrategyFieldValue(draft, slot, spec) {
  if (spec.storage === "solver") {
    const raw = draft?.solver?.[spec.name];
    return raw !== undefined && raw !== null ? raw : spec.defaultValue;
  }
  const owner = resolveSlotOwnerNode(draft, slot, spec);
  const raw = owner?.config?.[spec.name];
  return raw !== undefined && raw !== null ? raw : spec.defaultValue;
}

/** Collect all companion fields for a strategy together with their current values. @param {object} draft @param {object} slot @param {string} strategyId */
export function strategyFieldsWithValues(draft, slot, strategyId) {
  return strategyFieldSpecs(slot?.interface_id, strategyId).map(spec => ({
    ...spec,
    value: readStrategyFieldValue(draft, slot, spec),
  }));
}

/** Build a compact readout string for the canvas strategy strip (including key parameter values). @param {object} slot @param {object} draft */
export function formatStripStrategyValue(slot, draft) {
  const activeId = effectiveStrategyId(slot, draft?.strategies);
  const base = shortStrategyTitle(activeId, slot);
  if (slot.interface_id === "gap.transfer" && activeId === "fixed_h") {
    const h = readStrategyFieldValue(draft, slot, STRATEGY_FIELD_SPECS["gap.transfer/fixed_h"][0]);
    return Number.isFinite(Number(h)) ? `${base} ${formatValue(Number(h), 2)}` : base;
  }
  if (slot.interface_id === "skin.boundary" && activeId === "prescribed") {
    const t = readStrategyFieldValue(draft, slot, STRATEGY_FIELD_SPECS["skin.boundary/prescribed"][0]);
    return t !== "" && Number.isFinite(Number(t)) ? `${base} ${formatValue(Number(t), 1)}°C` : base;
  }
  if (slot.interface_id === "solar.effective_area" && activeId === "direct_projection") {
    const [azSpec, elSpec] = STRATEGY_FIELD_SPECS["solar.effective_area/direct_projection"];
    const az = readStrategyFieldValue(draft, slot, azSpec);
    const el = readStrategyFieldValue(draft, slot, elSpec);
    if (Number.isFinite(Number(az)) && Number.isFinite(Number(el))) {
      return `${base} ${formatValue(Number(az), 0)}°/${formatValue(Number(el), 0)}°`;
    }
  }
  return base;
}

/** List all nodes in the workflow that share an interface slot. @param {object} slot @param {object} draft */
export function sharedOwnersForSlot(slot, draft) {
  if (!slot?.interface_id || !draft?.nodes) return [];
  const owners = [];
  for (const node of draft.nodes) {
    if (node.strategy_slots?.some(item => item.interface_id === slot.interface_id)) {
      owners.push({id: node.id, title: cleanStrategyText(node.config?.label || node.title || node.type)});
    }
  }
  return owners;
}

/** Choose the adaptive UI control based on registered strategy count. @param {object[]} strategies */
export function strategyControlMode(strategies) {
  const count = strategies?.length ?? 0;
  if (count === 0) return "empty";
  if (count === 1) return "fixed";
  if (count <= 3) return "segmented";
  if (count <= 6) return "grid";
  return "select";
}

/** Prioritize visible slots when a future module exposes more than two interfaces. @param {object[]} slots @param {object} opts */
export function prioritizeSlots(slots, {strategies, compare, issues} = {}) {
  if (!slots || slots.length <= 2) return {visible: slots || [], overflow: []};
  const scored = slots.map((slot, index) => {
    const hasIssue = Boolean(issues && (slot.nodeIds || [slot.nodeId]).some(id => issues[id]));
    const isCompare = compare?.interface_id === slot.interface_id;
    const isCustom = isNonDefaultStrategy(slot, strategies);
    const rank = (hasIssue ? 100 : 0) + (isCompare ? 50 : 0) + (isCustom ? 25 : 0);
    return {slot, index, rank};
  });
  scored.sort((a, b) => b.rank - a.rank || a.index - b.index);
  return {
    visible: scored.slice(0, 2).map(item => item.slot),
    overflow: scored.slice(2).map(item => item.slot),
  };
}
