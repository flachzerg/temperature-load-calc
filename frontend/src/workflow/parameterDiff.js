/** Shared catalog path resolution, formatting and pending-change diffing against the last calculated run. */
import {nameOf} from "./graph";
import {categoryForGroup} from "./pipelineModel";
import {
  effectiveStrategyId, isStrategyConfigKey, shortStrategyTitle, strategyFieldSpecs,
} from "./strategy/strategyModel";
import {formatValue} from "./values";

/** Translate versioned scalar and stable table bindings for the historical parameter editor. @param {object} catalog */
export function adaptParameterCatalog(catalog) {
  if (!catalog || catalog.scalar_items[0]?.path) return catalog;
  const scalar_items = catalog.scalar_items.map(item => {
    const {scope, field, owner_type: owner} = item.binding;
    const keys = scope === "workflow_solver" ? ["workflow", "solver"] : scope === "node_config"
      ? ["workflow", "nodes", item.main_view_node_id, "config"] : ["aircraft", ...(owner ? owner.split(".") : [])];
    return {...item, path: [...keys, field].join(".")};
  });
  const table_schemas = Object.fromEntries(Object.entries(catalog.table_schemas).map(([name, table]) => [name, {
    ...table, rows: table.rows.map(row => ({...row, items: row.items.map(item => ({...item,
      path: ["aircraft", table.id, row[table.key], item.binding.field].join(".")}))})),
  }]));
  return {...catalog, scalar_items, table_schemas};
}

export const PARAM_OPTIONS = {
  direct: "直接指定", velocity: "按风速计算", handoff_rounded_6: "保留 6 位", exact: "全精度",
  sea_level_101325: "海平面 101325 Pa", ambient_altitude: "当地大气压", pressurized: "增压",
};

export const PARAM_ROW_KEYS = {
  frames: "number", segments: "id", glazing_conduction: "id", glazing_optical: "id", nodes: "id",
};

const SYNCED_GLAZING_ROWS = new Set(["windshield", "vent", "observation"]);
const SYNCED_GLAZING_COLS = new Set(["count", "area_m2"]);

/** Return the paired glazing parameter ID when a window's physical count or area is shared across conduction and solar optics.
 * @param {string} itemId */
export function pairedGlazingItemId(itemId) {
  const match = /^glazing_(conduction|optical)\.(\w+)\.(count|area_m2)$/.exec(String(itemId || ""));
  if (!match || !SYNCED_GLAZING_ROWS.has(match[2]) || !SYNCED_GLAZING_COLS.has(match[3])) return null;
  return `glazing_${match[1] === "conduction" ? "optical" : "conduction"}.${match[2]}.${match[3]}`;
}

/** Distinguish numeric identity keys from explicit zero-based subscripts. @param {string} path */
export function parsePath(path) {
  const keys = path.replace(/\[(id|number)=([\w-]+)\]/g, ".$2").replace(/\[(\d+)\]/g, ".#$1").split(".");
  if (!["workflow", "aircraft"].includes(keys[0]) || keys.length < 2 ||
    keys.some(key => !/^(?:[\w-]+|#\d+)$/.test(key) || ["__proto__", "prototype", "constructor"].includes(key))) {
    throw new Error("不支持的参数路径 " + path);
  }
  return keys;
}

/** Traverse logical keys without creating absent rows on reads. @param {object} project @param {string[]} keys */
export function readPath(project, keys) {
  return keys.reduce((parent, key, index) => {
    if (index === 0 && key === "aircraft" && project?.model) return project.model;
    if (Array.isArray(parent)) {
      if (key.startsWith("#")) return parent[Number(key.slice(1))];
      return parent.find(row => String(row[PARAM_ROW_KEYS[keys[index - 1]]]) === key);
    }
    return parent && Object.hasOwn(parent, key) ? parent[key] : undefined;
  }, project);
}

/** Resolve inherited SI fields on sparse projects without pinning derived defaults. @param {object} project @param {object} item @param {Map} fields */
export function effectiveValue(project, item, fields) {
  const raw = readPath(project, item.keys);
  const aircraft = project?.model ?? project?.aircraft;
  if (item.id === "inside_convection_w_m2_k" && aircraft?.inside_convection_mode === "velocity") {
    return 10.86 + 4.98 * (aircraft.inside_air_speed_m_s ?? fields.get("inside_air_speed_m_s").default);
  }
  if (raw != null) return raw;
  if (item.id === "equipment.cabin_w") {
    const config = project?.workflow?.nodes?.find(node => node.id === "n22")?.config;
    return config?.cockpit_w != null ? 0 : config?.power_w ?? config?.equipment_w ?? aircraft?.equipment_w ?? item.default;
  }
  if (item.id === "floor.length_m") return aircraft?.segments?.find(row => row.id === "C")?.length_m ?? item.default;
  if (item.group === "segments" && ["crossings", "stringer_length_m"].includes(item.column)) {
    const row = aircraft?.segments?.find(entry => entry.id === item.keys[2]);
    const count = fields.get("segments." + item.keys[2] + ".stringer_count").default;
    const length = fields.get("segments." + item.keys[2] + ".length_m").default;
    const scaled = item.default * ((row?.stringer_count ?? count) / count);
    if (item.column === "crossings") {
      return scaled % 1 === 0.5 ? 2 * Math.round(scaled / 2) : Math.round(scaled);
    }
    return scaled * ((row?.length_m ?? length) / length);
  }
  return item.default ?? item.value;
}

/** Shift decimal millimetres exactly as the transport does. @param {number} value @param {number} scale @param {boolean} [inverse] */
export function convertUnit(value, scale, inverse = false) {
  if (scale === 1) return value;
  if (scale !== 1000) return inverse ? value / scale : value * scale;
  const [digits, exponent = 0] = String(value).split("e");
  return Number(digits + "e" + (Number(exponent) + (inverse ? -3 : 3)));
}

/** Produce a readable value in catalog display units. @param {object} item @param {unknown} value */
export function displayParamValue(item, value) {
  if (typeof value === "number") return String(convertUnit(value, item.scale));
  if (typeof value === "boolean") return value ? "是" : "否";
  if (Array.isArray(value)) return value.join(", ");
  return PARAM_OPTIONS[value] || String(value ?? "—");
}

/** Format a compact display string for pending change chips. @param {object} item @param {unknown} value */
function compactParamText(item, value) {
  if (typeof value === "number") return formatValue(convertUnit(value, item.scale), 6);
  return displayParamValue(item, value);
}

/** Collect every pending engineering change relative to the last calculated snapshot.
 * @param {object} args */
export function collectPendingChanges({catalog, nodeCatalog, project, baselineProject, scenarioSetId, baselineScenarioSetId, compare, baselineCompare}) {
  if (!catalog || !project || !baselineProject) return [];
  const changes = [];

  // 1. Parameter catalog differences (deduplicating synced glazing conduction/optical pairs)
  const tables = Object.values(catalog.table_schemas || {});
  const allItems = [...(catalog.scalar_items || []), ...tables.flatMap(table => table.rows.flatMap(row => row.items))];
  const fields = new Map(allItems.map(item => [item.id, {...item, keys: parsePath(item.path)}]));
  const velocityNow = (project.model ?? project.aircraft)?.inside_convection_mode === "velocity";
  const seenSynced = new Set();
  for (const item of fields.values()) {
    if (item.id === (velocityNow ? "inside_convection_w_m2_k" : "inside_air_speed_m_s")) continue;
    if (seenSynced.has(item.id)) continue;
    const currentVal = effectiveValue(project, item, fields);
    const baseVal = effectiveValue(baselineProject, item, fields);
    if (JSON.stringify(currentVal) === JSON.stringify(baseVal)) continue;
    const pairedId = pairedGlazingItemId(item.id);
    const paired = pairedId ? fields.get(pairedId) : null;
    const pairedSynced = paired && JSON.stringify(effectiveValue(project, paired, fields)) === JSON.stringify(currentVal)
      && JSON.stringify(effectiveValue(baselineProject, paired, fields)) === JSON.stringify(baseVal);
    if (pairedSynced) seenSynced.add(pairedId);
    let label = item.label.replace(/^B4 /, "4 框前隔板 ").replace(/^B26 /, "26 框后隔板 ");
    if ((item.group === "glazing_conduction" || item.group === "glazing_optical") && !pairedSynced) {
      label = `${item.group === "glazing_optical" ? "太阳光学" : "透明面导热"} / ${label}`;
    }
    const owner = project.workflow?.nodes?.find(n => n.id === item.main_view_node_id && n.type === item.owner_node_type)
      ?? project.workflow?.nodes?.find(n => n.type === item.owner_node_type);
    const unit = item.display_unit && item.display_unit !== "-" ? item.display_unit : "";
    changes.push({
      id: "param:" + item.id,
      kind: "param",
      label,
      beforeText: compactParamText(item, baseVal),
      afterText: compactParamText(item, currentVal),
      unit,
      nodeId: owner?.id || "",
      group: item.group,
      category: categoryForGroup(item.group),
    });
  }

  // 2. Strategy differences (comparing effective strategy IDs so explicit defaults never create false diffs)
  const nowStrats = project.workflow?.strategies || {};
  const baseStrats = baselineProject.workflow?.strategies || {};
  const slotByInterface = new Map();
  for (const spec of nodeCatalog || []) {
    for (const slot of spec.strategy_slots || []) {
      if (!slotByInterface.has(slot.interface_id)) slotByInterface.set(slot.interface_id, slot);
    }
  }
  for (const node of project.workflow?.nodes || []) {
    for (const slot of node.strategy_slots || []) {
      if (!slotByInterface.has(slot.interface_id)) slotByInterface.set(slot.interface_id, slot);
    }
  }
  const allInterfaces = new Set([...slotByInterface.keys(), ...Object.keys(nowStrats), ...Object.keys(baseStrats)]);
  for (const iface of allInterfaces) {
    const slot = slotByInterface.get(iface);
    const beforeId = slot ? effectiveStrategyId(slot, baseStrats) : (baseStrats[iface] || "");
    const afterId = slot ? effectiveStrategyId(slot, nowStrats) : (nowStrats[iface] || "");
    if (beforeId === afterId) continue;
    const owners = (project.workflow?.nodes || []).filter(n => n.strategy_slots?.some(s => s.interface_id === iface));
    changes.push({
      id: "strategy:" + iface,
      kind: "strategy",
      label: slot?.label || iface,
      beforeText: slot ? shortStrategyTitle(beforeId, slot) : (beforeId || "默认"),
      afterText: slot ? shortStrategyTitle(afterId, slot) : (afterId || "默认"),
      unit: "",
      nodeId: owners[0]?.id || "",
      nodeIds: owners.map(n => n.id),
      slotId: iface,
    });
  }

  // 2b. Field-level strategy companion parameters stored on node.config (solver fields are deduplicated in section 1)
  const nowNodes = new Map((project.workflow?.nodes || []).map(n => [n.id, n]));
  const baseNodes = new Map((baselineProject.workflow?.nodes || []).map(n => [n.id, n]));
  for (const [iface, slot] of slotByInterface) for (const {id: strategyId} of slot.strategies) {
    const specs = strategyFieldSpecs(slot, strategyId);
    const activeNow = (slot ? effectiveStrategyId(slot, nowStrats) : nowStrats[iface]) === strategyId
      || (compare?.interface_id === iface && (compare.strategy_a === strategyId || compare.strategy_b === strategyId));
    const activeBase = (slot ? effectiveStrategyId(slot, baseStrats) : baseStrats[iface]) === strategyId
      || (baselineCompare?.interface_id === iface && (baselineCompare.strategy_a === strategyId || baselineCompare.strategy_b === strategyId));
    if (!activeNow && !activeBase) continue;
    for (const spec of specs) {
      if (spec.storage !== "node_config") continue;
      const nowNode = [...nowNodes.values()].find(n => n.type === spec.nodeType);
      const baseNode = (nowNode && baseNodes.get(nowNode.id)) || [...baseNodes.values()].find(n => n.type === spec.nodeType);
      const rawNow = nowNode?.config?.[spec.binding.field];
      const rawBase = baseNode?.config?.[spec.binding.field];
      const effNow = rawNow !== undefined && rawNow !== null ? rawNow : spec.defaultValue;
      const effBase = rawBase !== undefined && rawBase !== null ? rawBase : spec.defaultValue;
      if (JSON.stringify(effNow) === JSON.stringify(effBase)) continue;
      changes.push({
        id: "strategy-field:" + iface + ":" + spec.fieldKey,
        kind: "strategy",
        label: spec.fullLabel || spec.label,
        beforeText: effBase === "" || effBase == null ? "未设置" : formatValue(Number(effBase), 4),
        afterText: effNow === "" || effNow == null ? "未设置" : formatValue(Number(effNow), 4),
        unit: spec.unit || "",
        nodeId: nowNode?.id || "",
        nodeIds: nowNode ? [nowNode.id] : [],
        slotId: iface,
      });
    }
  }

  // 3. Node enable/disable, topology additions/removals & non-catalog custom config edits
  const stripStrategyFields = (nodeType, cfg = {}) => Object.fromEntries(
    Object.entries(cfg || {}).filter(([key]) => !isStrategyConfigKey(nodeType, key, slotByInterface.values())),
  );
  for (const [id, node] of nowNodes) {
    const prev = baseNodes.get(id);
    if (!prev) {
      changes.push({id: "node-add:" + id, kind: "node", label: nameOf(node), beforeText: "无", afterText: "新增节点", unit: "", nodeId: id});
      continue;
    }
    const prevOn = prev.enabled !== false;
    const nowOn = node.enabled !== false;
    if (prevOn !== nowOn) {
      changes.push({
        id: "node-toggle:" + id,
        kind: "node",
        label: nameOf(node),
        beforeText: prevOn ? "开启" : "关闭",
        afterText: nowOn ? "开启" : "关闭",
        unit: "",
        nodeId: id,
      });
    }
    // Detect custom/plugin node config edits not covered by the parameter catalog or strategy field diffs
    if (node.id !== "n22" && JSON.stringify(stripStrategyFields(prev.type, prev.config)) !== JSON.stringify(stripStrategyFields(node.type, node.config))) {
      changes.push({
        id: "node-cfg:" + id,
        kind: "node",
        label: nameOf(node) + "配置",
        beforeText: "原配置",
        afterText: "已调整",
        unit: "",
        nodeId: id,
      });
    }
  }
  for (const [id, prev] of baseNodes) {
    if (!nowNodes.has(id)) {
      changes.push({id: "node-del:" + id, kind: "node", label: nameOf(prev), beforeText: "已启用", afterText: "已删除", unit: "", nodeId: ""});
    }
  }

  // Edge topology edits
  const nowEdges = (project.workflow?.edges || []).map(e => `${e.from}->${e.to}`).sort().join("|");
  const baseEdges = (baselineProject.workflow?.edges || []).map(e => `${e.from}->${e.to}`).sort().join("|");
  if (nowEdges !== baseEdges && !changes.some(c => c.kind === "node")) {
    changes.push({id: "edges:changed", kind: "topology", label: "流程连线", beforeText: "原拓扑", afterText: "已更新", unit: "", nodeId: ""});
  }

  // 4. Scenario set edits
  const nowSet = project.scenario_sets?.find(s => s.id === scenarioSetId);
  const baseSet = baselineProject.scenario_sets?.find(s => s.id === (baselineScenarioSetId || scenarioSetId));
  if (nowSet && baseSet && JSON.stringify(nowSet.scenarios) !== JSON.stringify(baseSet.scenarios)) {
    const nowById = new Map(nowSet.scenarios.map(s => [s.id, s]));
    const baseById = new Map(baseSet.scenarios.map(s => [s.id, s]));
    let added = 0, removed = 0, edited = 0;
    for (const [id, row] of nowById) {
      if (!baseById.has(id)) added++;
      else if (JSON.stringify(row) !== JSON.stringify(baseById.get(id))) edited++;
    }
    for (const id of baseById.keys()) if (!nowById.has(id)) removed++;
    const parts = [];
    if (added) parts.push(`新增 ${added}`);
    if (removed) parts.push(`删除 ${removed}`);
    if (edited) parts.push(`修改 ${edited}`);
    changes.push({
      id: "scenarios:changed",
      kind: "scenario",
      label: "工况包线",
      beforeText: `${baseSet.scenarios.length} 工况`,
      afterText: parts.join(" / ") || `${nowSet.scenarios.length} 工况`,
      unit: "",
      nodeId: "",
    });
  }

  // 5. Comparison config changed
  if (JSON.stringify(compare || null) !== JSON.stringify(baselineCompare || null)) {
    const describeCompare = cfg => {
      if (!cfg) return "未启用";
      const slot = slotByInterface.get(cfg.interface_id);
      const a = shortStrategyTitle(cfg.strategy_a, slot);
      const b = shortStrategyTitle(cfg.strategy_b, slot);
      return `${slot?.label || cfg.interface_id} (${a} / ${b})`;
    };
    const targetIface = compare?.interface_id || baselineCompare?.interface_id || "";
    const owners = targetIface
      ? (project.workflow?.nodes || []).filter(n => n.strategy_slots?.some(s => s.interface_id === targetIface))
      : [];
    changes.push({
      id: "compare:changed",
      kind: "strategy",
      label: "A/B 策略对比",
      beforeText: describeCompare(baselineCompare),
      afterText: describeCompare(compare),
      unit: "",
      nodeId: owners[0]?.id || "",
      nodeIds: owners.map(n => n.id),
      slotId: targetIface,
    });
  }

  return changes;
}
